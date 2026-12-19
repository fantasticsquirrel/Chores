from __future__ import annotations

from datetime import UTC, datetime

import pytest
from fastapi import Response

from app.api import calendar_ics as ics_api
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.schemas.calendar_export_consent import UpdateCalendarExportConsentRequest
from app.services.calendar.access import CalendarError, actor_member
from app.services.calendar.export_consent import (
    child_export_allowed,
    list_export_consent,
    update_child_export_consent_no_commit,
)
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def consent_env(tmp_path_factory: pytest.TempPathFactory):
    environment = pytest.MonkeyPatch()
    tmp_path = tmp_path_factory.mktemp("calendar-export-consent")
    environment.setenv("APP_ENV", "test")
    environment.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'consent.sqlite'}")
    environment.setenv("SECRET_KEY", "c" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Consent household", timezone="Europe/Berlin"
        )
        other = household_with_owner(session, name="Other", timezone="UTC")
        child = Child(household_id=household.id, name="Mira", active=True)
        sibling = Child(household_id=household.id, name="Noah", active=True)
        outside_child = Child(household_id=other.id, name="Outside", active=True)
        session.add_all((child, sibling, outside_child))
        session.flush()
        parent = User(
            household_id=household.id,
            email="consent-parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        second_parent = User(
            household_id=household.id,
            email="consent-second@example.test",
            password_hash="unused",
            role=UserRole.PARENT_ADMIN,
        )
        child_user = User(
            household_id=household.id,
            child_id=child.id,
            email="consent-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
        )
        outsider = User(
            household_id=other.id,
            email="consent-outsider@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        session.add_all((parent, second_parent, child_user, outsider))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        modules.set_household_access(
            session,
            household_id=other.id,
            module_key="calendar",
            enabled=True,
        )
        session.commit()
        ids = {
            "parent": parent.id,
            "second_parent": second_parent.id,
            "child": child_user.id,
            "outsider": outsider.id,
            "child_record": child.id,
        }
    yield factory, ids
    environment.undo()


def test_export_consent_defaults_off_and_is_household_scoped(consent_env) -> None:
    factory, ids = consent_env
    with factory() as session:
        parent = session.get(User, ids["parent"])
        child = session.get(User, ids["child"])
        outsider = session.get(User, ids["outsider"])
        child_member = actor_member(session, child)
        outsider_member = actor_member(session, outsider)

        parent_state = list_export_consent(session, actor=parent)
        assert parent_state["actor_member_id"] == actor_member(session, parent).id
        assert parent_state["can_manage"] is True
        assert [item["display_name"] for item in parent_state["items"]] == [
            "Mira",
            "Noah",
        ]
        assert all(
            item["allowed"] is False and item["version"] == 0
            for item in parent_state["items"]
        )
        child_state = list_export_consent(session, actor=child)
        assert child_state == {
            "can_manage": False,
            "items": [
                {
                    "member_id": child_member.id,
                    "display_name": "Mira",
                    "allowed": False,
                    "version": 0,
                }
            ],
        }
        assert child_export_allowed(session, actor=child) is False

        with pytest.raises(CalendarError) as crossed:
            update_child_export_consent_no_commit(
                session,
                actor=parent,
                member_id=outsider_member.id,
                expected_version=0,
                enabled=True,
            )
        assert crossed.value.code == "not_found"


def test_parent_export_consent_identifies_the_exact_authenticated_member(
    consent_env,
) -> None:
    factory, ids = consent_env
    with factory() as session:
        parent = session.get(User, ids["parent"])
        second_parent = session.get(User, ids["second_parent"])
        outsider = session.get(User, ids["outsider"])

        parent_state = list_export_consent(session, actor=parent)
        second_parent_state = list_export_consent(session, actor=second_parent)
        outsider_state = list_export_consent(session, actor=outsider)

        assert parent_state["actor_member_id"] == actor_member(session, parent).id
        assert second_parent_state["actor_member_id"] == actor_member(
            session, second_parent
        ).id
        assert parent_state["actor_member_id"] != second_parent_state[
            "actor_member_id"
        ]
        assert outsider_state["actor_member_id"] == actor_member(
            session, outsider
        ).id
        assert outsider_state["actor_member_id"] not in {
            parent_state["actor_member_id"],
            second_parent_state["actor_member_id"],
        }


def test_grant_revoke_stale_write_and_current_grantor_access(consent_env) -> None:
    factory, ids = consent_env
    with factory() as session:
        parent = session.get(User, ids["parent"])
        child = session.get(User, ids["child"])
        member = actor_member(session, child)
        granted = update_child_export_consent_no_commit(
            session,
            actor=parent,
            member_id=member.id,
            expected_version=0,
            enabled=True,
        )
        assert granted["allowed"] is True
        assert granted["version"] == 1
        session.commit()

    with factory() as session:
        child = session.get(User, ids["child"])
        assert child_export_allowed(session, actor=child) is True

    with factory() as session:
        parent = session.get(User, ids["parent"])
        child = session.get(User, ids["child"])
        member = actor_member(session, child)
        with pytest.raises(CalendarError) as stale:
            update_child_export_consent_no_commit(
                session,
                actor=parent,
                member_id=member.id,
                expected_version=0,
                enabled=False,
            )
        assert stale.value.code == "stale_version"
        assert stale.value.extra == {"current_version": 1}
        ModuleService().set_user_access(
            session,
            parent,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        session.commit()

    with factory() as session:
        parent = session.get(User, ids["parent"])
        child = session.get(User, ids["child"])
        view_only = list_export_consent(session, actor=parent)
        assert view_only["can_manage"] is False
        assert next(
            item
            for item in view_only["items"]
            if item["display_name"] == "Mira"
        )["allowed"] is False
        assert child_export_allowed(session, actor=child) is False

    with factory() as session:
        second_parent = session.get(User, ids["second_parent"])
        child = session.get(User, ids["child"])
        member = actor_member(session, child)
        refreshed = update_child_export_consent_no_commit(
            session,
            actor=second_parent,
            member_id=member.id,
            expected_version=1,
            enabled=True,
        )
        assert refreshed["allowed"] is True
        assert refreshed["version"] == 2
        revoked = update_child_export_consent_no_commit(
            session,
            actor=second_parent,
            member_id=member.id,
            expected_version=2,
            enabled=False,
        )
        assert revoked["allowed"] is False
        assert revoked["version"] == 3
        session.commit()

    with factory() as session:
        child = session.get(User, ids["child"])
        assert child_export_allowed(session, actor=child) is False


def test_inactive_or_reactivated_membership_never_inherits_consent(consent_env) -> None:
    factory, ids = consent_env
    with factory() as session:
        parent = session.get(User, ids["parent"])
        child_user = session.get(User, ids["child"])
        member = actor_member(session, child_user)
        update_child_export_consent_no_commit(
            session,
            actor=parent,
            member_id=member.id,
            expected_version=0,
            enabled=True,
        )
        child = session.get(Child, ids["child_record"])
        child.active = False
        session.commit()

    with factory() as session:
        child_user = session.get(User, ids["child"])
        with pytest.raises(CalendarError) as inactive:
            actor_member(session, child_user)
        assert inactive.value.code == "not_found"
        child = session.get(Child, ids["child_record"])
        child.active = True
        child.created_at = datetime.now(UTC)
        session.commit()

    with factory() as session:
        child_user = session.get(User, ids["child"])
        member = actor_member(session, child_user)
        assert member.active_until is None
        assert child_export_allowed(session, actor=child_user) is False


def test_child_cannot_change_export_consent(consent_env) -> None:
    factory, ids = consent_env
    with factory() as session:
        child = session.get(User, ids["child"])
        member = actor_member(session, child)
        with pytest.raises(CalendarError) as denied:
            update_child_export_consent_no_commit(
                session,
                actor=child,
                member_id=member.id,
                expected_version=0,
                enabled=True,
            )
        assert denied.value.code == "forbidden"


def test_consent_api_replay_revalidates_current_target_state(consent_env) -> None:
    factory, ids = consent_env
    payload = UpdateCalendarExportConsentRequest(
        operation_id="grant-mira", expected_version=0, enabled=True
    )
    with factory() as session:
        parent = session.get(User, ids["parent"])
        child = session.get(User, ids["child"])
        member = actor_member(session, child)
        first = ics_api.export_consent_update(
            payload=payload,
            response=Response(),
            member_id=member.id,
            actor=parent,
            session=session,
        )
        assert first["replayed"] is False
        assert first["result"]["allowed"] is True

    with factory() as session:
        second_parent = session.get(User, ids["second_parent"])
        child = session.get(User, ids["child"])
        member = actor_member(session, child)
        revoked = ics_api.export_consent_update(
            payload=UpdateCalendarExportConsentRequest(
                operation_id="revoke-mira",
                expected_version=1,
                enabled=False,
            ),
            response=Response(),
            member_id=member.id,
            actor=second_parent,
            session=session,
        )
        assert revoked["result"]["allowed"] is False

    with factory() as session:
        parent = session.get(User, ids["parent"])
        child = session.get(User, ids["child"])
        member = actor_member(session, child)
        replay = ics_api.export_consent_update(
            payload=payload,
            response=Response(),
            member_id=member.id,
            actor=parent,
            session=session,
        )
        assert replay["replayed"] is True
        assert replay["result"]["allowed"] is False
        assert replay["result"]["version"] == 2
