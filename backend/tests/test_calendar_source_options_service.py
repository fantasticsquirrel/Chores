from __future__ import annotations

from datetime import date
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.config import Settings
from app.db import get_session_factory, initialize_database
from app.models.calendar import CalendarMember
from app.models.chores import Chore, ChoreAllowedChild, ChoreRotationMember
from app.models.discovery import (
    DiscoveryExplorationAccess,
    DiscoveryPackage,
    DiscoveryPackageGrant,
    DiscoveryPackageVersion,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    ScheduleMode,
    UserRole,
)
from app.models.identity import Child, User
from app.models.modules import Module, UserModuleAccess
from app.services.calendar.source_options import source_options
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


def _settings(path: Path) -> Settings:
    return Settings(
        app_env="test",
        database_url=f"sqlite:///{path}",
        secret_key="s" * 32,
        log_level="INFO",
        session_cookie_secure=False,
    )


def _member(
    household_id: int,
    *,
    name: str,
    child_id: int | None = None,
    user_id: int | None = None,
) -> CalendarMember:
    return CalendarMember(
        id=str(uuid4()),
        household_id=household_id,
        kind="child" if child_id is not None else "parent",
        child_id=child_id,
        user_id=user_id,
        display_name=name,
        accent="#3569a8",
        active_from=date(2026, 1, 1),
    )


@pytest.fixture
def source_env(tmp_path: Path):
    settings = _settings(tmp_path / "source-options.sqlite")
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)
    with factory() as session:
        home = household_with_owner(session, name="Home", timezone="UTC")
        other = household_with_owner(session, name="Other", timezone="UTC")
        parent = session.get(User, home.owner_user_id)
        assert parent is not None
        parent.role = UserRole.PARENT
        parent.email = "parent@example.test"
        child_one = Child(household_id=home.id, name="Same name", active=True)
        child_two = Child(household_id=home.id, name="Same name", active=True)
        inactive = Child(household_id=home.id, name="Old name", active=False)
        foreign = Child(household_id=other.id, name="Same name", active=True)
        session.add_all((child_one, child_two, inactive, foreign))
        session.flush()
        members = {
            "one": _member(home.id, name="Shared alias", child_id=child_one.id),
            "two": _member(home.id, name="Shared alias", child_id=child_two.id),
            "inactive": _member(home.id, name="Old alias", child_id=inactive.id),
            "foreign": _member(other.id, name="Shared alias", child_id=foreign.id),
            "parent": _member(home.id, name="Parent", user_id=parent.id),
        }
        session.add_all(members.values())
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session, household_id=home.id, module_key="calendar", enabled=True
        )
        modules.set_household_access(
            session,
            household_id=home.id,
            module_key="discovery-lab",
            enabled=True,
        )
        modules.set_user_access(
            session,
            parent,
            "chores",
            can_view=False,
            can_manage=False,
        )
        session.add_all(
            (
                DiscoveryExplorationAccess(
                    household_id=home.id,
                    child_id=child_one.id,
                    exploration_id="only-two",
                    enabled=False,
                ),
                DiscoveryExplorationAccess(
                    household_id=home.id,
                    child_id=child_two.id,
                    exploration_id="only-one",
                    enabled=False,
                ),
                DiscoveryPackage(
                    household_id=home.id,
                    package_id="package-current",
                    published_version="v2",
                ),
            )
        )
        session.flush()
        for version in ("v1", "v2"):
            session.add(
                DiscoveryPackageVersion(
                    household_id=home.id,
                    package_id="package-current",
                    version=version,
                    runtime="worker-v1",
                    checksum=version.ljust(64, "0"),
                    payload_json="{}",
                )
            )
        session.flush()
        session.add_all(
            (
                DiscoveryPackageGrant(
                    household_id=home.id,
                    child_id=child_one.id,
                    package_id="package-current",
                    version="v2",
                    enabled=True,
                ),
                DiscoveryPackageGrant(
                    household_id=home.id,
                    child_id=child_two.id,
                    package_id="package-current",
                    version="v1",
                    enabled=True,
                ),
            )
        )
        session.commit()
        yield {
            "factory": factory,
            "home": home.id,
            "parent": parent.id,
            "child_one": child_one.id,
            "child_two": child_two.id,
            "member_one": members["one"].id,
            "member_two": members["two"].id,
            "inactive_member": members["inactive"].id,
            "foreign_member": members["foreign"].id,
            "parent_member": members["parent"].id,
        }


def test_discovery_options_intersect_opaque_members_without_chores_access(
    source_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalog = (
        {"id": "only-one", "title": "First child only"},
        {"id": "only-two", "title": "Second child only"},
        {"id": "common", "title": "Common activity"},
        {
            "id": "package-current",
            "title": "Revoked package",
            "package": {"version": "v2"},
        },
    )
    monkeypatch.setattr(
        "app.services.calendar.source_options.household_catalog",
        lambda _session, _household_id: catalog,
    )
    with source_env["factory"]() as session:
        actor = session.get(User, source_env["parent"])
        assert actor is not None
        before = (len(session.new), len(session.dirty), len(session.deleted))
        result = source_options(
            session,
            actor=actor,
            kind="discovery_activity",
            selected_child_member_ids=[
                source_env["member_one"],
                source_env["member_two"],
            ],
        )
        after = (len(session.new), len(session.dirty), len(session.deleted))

    assert result == [
        {
            "kind": "discovery_activity",
            "source_id": "common",
            "title": "Common activity",
        }
    ]
    assert before == after == (0, 0, 0)
    assert "child_id" not in str(result)


@pytest.mark.parametrize("member_key", ["inactive_member", "foreign_member", "parent_member"])
def test_source_options_reject_stale_foreign_and_non_child_members(
    source_env, member_key: str
) -> None:
    with source_env["factory"]() as session:
        actor = session.get(User, source_env["parent"])
        assert actor is not None
        with pytest.raises(HTTPException) as error:
            source_options(
                session,
                actor=actor,
                kind="discovery_activity",
                selected_child_member_ids=[source_env[member_key]],
            )
    assert error.value.status_code == 404
    assert error.value.detail == "Calendar member not found."


def test_chore_options_batch_intersect_allowed_rotation_and_owner(source_env) -> None:
    with source_env["factory"]() as session:
        actor = session.get(User, source_env["parent"])
        assert actor is not None
        access = session.get(
            UserModuleAccess, {"user_id": actor.id, "module_key": "chores"}
        )
        assert access is not None
        access.can_view = True
        common = Chore(
            household_id=source_env["home"],
            name="Shared task",
            reward_cents=700,
            start_date=date(2026, 1, 1),
            schedule_mode=ScheduleMode.NONE,
            completion_mode=CompletionMode.PER_CHILD,
            assignment_mode=AssignmentMode.STATIC,
        )
        one_only = Chore(
            household_id=source_env["home"],
            name="First only",
            reward_cents=0,
            start_date=date(2026, 1, 1),
            schedule_mode=ScheduleMode.NONE,
            completion_mode=CompletionMode.PER_CHILD,
            assignment_mode=AssignmentMode.STATIC,
        )
        rotating = Chore(
            household_id=source_env["home"],
            name="Rotation common",
            reward_cents=0,
            start_date=date(2026, 1, 1),
            schedule_mode=ScheduleMode.NONE,
            completion_mode=CompletionMode.PER_CHILD,
            assignment_mode=AssignmentMode.ROTATING,
        )
        other_owner = User(
            household_id=source_env["home"],
            email="owner@example.test",
            password_hash="hash",
            role=UserRole.PARENT,
            active=True,
        )
        session.add_all((common, one_only, rotating, other_owner))
        session.flush()
        session.add(
            ChoreAllowedChild(chore_id=one_only.id, child_id=source_env["child_one"])
        )
        session.add_all(
            (
                ChoreRotationMember(
                    chore_id=rotating.id,
                    child_id=source_env["child_one"],
                    position=0,
                ),
                ChoreRotationMember(
                    chore_id=rotating.id,
                    child_id=source_env["child_two"],
                    position=1,
                ),
                Chore(
                    household_id=source_env["home"],
                    owner_user_id=other_owner.id,
                    name="Another parent's task",
                    reward_cents=0,
                    start_date=date(2026, 1, 1),
                    schedule_mode=ScheduleMode.NONE,
                    completion_mode=CompletionMode.PER_CHILD,
                    assignment_mode=AssignmentMode.STATIC,
                ),
            )
        )
        session.flush()
        result = source_options(
            session,
            actor=actor,
            kind="chore_reservation",
            selected_child_member_ids=[
                source_env["member_one"],
                source_env["member_two"],
            ],
        )

    assert result == [
        {
            "kind": "chore_reservation",
            "source_id": str(common.id),
            "title": "Shared task",
        },
        {
            "kind": "chore_reservation",
            "source_id": str(rotating.id),
            "title": "Rotation common",
        },
    ]


def test_source_options_require_parent_calendar_manage_and_source_view(source_env) -> None:
    with source_env["factory"]() as session:
        actor = session.get(User, source_env["parent"])
        assert actor is not None
        ModuleService().set_user_access(
            session,
            actor,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        with pytest.raises(HTTPException) as read_only:
            source_options(
                session,
                actor=actor,
                kind="discovery_activity",
                selected_child_member_ids=[source_env["member_one"]],
            )
        assert read_only.value.status_code == 403

        actor.role = UserRole.CHILD
        actor.child_id = source_env["child_one"]
        with pytest.raises(HTTPException) as child_role:
            source_options(
                session,
                actor=actor,
                kind="discovery_activity",
                selected_child_member_ids=[source_env["member_one"]],
            )
        assert child_role.value.status_code == 403


def test_source_options_reject_missing_and_disabled_source_grants(source_env) -> None:
    with source_env["factory"]() as session:
        actor = session.get(User, source_env["parent"])
        assert actor is not None
        with pytest.raises(HTTPException) as missing_chore_grant:
            source_options(
                session,
                actor=actor,
                kind="chore_reservation",
                selected_child_member_ids=[source_env["member_one"]],
            )
        assert missing_chore_grant.value.status_code == 403

        discovery = session.get(Module, "discovery-lab")
        assert discovery is not None
        discovery.enabled = False
        session.flush()
        with pytest.raises(HTTPException) as disabled_source:
            source_options(
                session,
                actor=actor,
                kind="discovery_activity",
                selected_child_member_ids=[source_env["member_one"]],
            )
        assert disabled_source.value.status_code == 403
