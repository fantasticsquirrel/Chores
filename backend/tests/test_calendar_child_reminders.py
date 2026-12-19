from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path

import pytest
from fastapi import FastAPI, Response
from fastapi import routing as fastapi_routing
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import select

from app.api.calendar_child_reminders import patch_child_reminder_defaults
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.error_handling import CsrfProtectionMiddleware
from app.main import create_app
from app.models.calendar import CalendarMember
from app.models.calendar_alerts import (
    CalendarReminderMute,
    CalendarReminderPreference,
    CalendarReminderTrigger,
)
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.security import hash_password
from app.security.csrf import CSRF_COOKIE_NAME, CSRF_HEADER_NAME
from app.security.sessions import SESSION_COOKIE_NAME
from app.schemas.calendar_child_reminders import (
    CalendarChildReminderDefaultChanges,
    UpdateCalendarChildReminderDefaultsRequest,
)
from app.services.calendar.access import CalendarError
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.child_reminders import (
    child_reminder_defaults,
    update_child_reminder_defaults_no_commit,
)
from app.services.calendar.members import actor_member, list_active_roster
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-child-reminder-password"


@pytest.fixture
def child_reminder_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv(
        "DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-child-reminders.sqlite'}"
    )
    monkeypatch.setenv("SECRET_KEY", "r" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        home = household_with_owner(
            session, name="Reminder home", timezone="Europe/Berlin"
        )
        other = household_with_owner(session, name="Other home", timezone="UTC")
        linked = Child(household_id=home.id, name="Mira", active=True)
        no_login = Child(household_id=home.id, name="No login", active=True)
        inactive = Child(household_id=home.id, name="Inactive", active=False)
        outside_child = Child(household_id=other.id, name="Outside", active=True)
        session.add_all((linked, no_login, inactive, outside_child))
        session.flush()
        parent = User(
            household_id=home.id,
            email="reminder-parent@example.test",
            role=UserRole.PARENT,
            password_hash=hash_password(PASSWORD),
        )
        view_only = User(
            household_id=home.id,
            email="reminder-viewer@example.test",
            role=UserRole.PARENT,
            password_hash=hash_password(PASSWORD),
        )
        child_user = User(
            household_id=home.id,
            email="mira-reminders@example.test",
            role=UserRole.CHILD,
            child_id=linked.id,
            password_hash=hash_password(PASSWORD),
        )
        inactive_user = User(
            household_id=home.id,
            email="inactive-reminders@example.test",
            role=UserRole.CHILD,
            child_id=inactive.id,
            password_hash=hash_password(PASSWORD),
        )
        outsider = User(
            household_id=other.id,
            email="outside-reminders@example.test",
            role=UserRole.CHILD,
            child_id=outside_child.id,
            password_hash=hash_password(PASSWORD),
        )
        session.add_all((parent, view_only, child_user, inactive_user, outsider))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session, household_id=home.id, module_key="calendar", enabled=True
        )
        modules.set_household_access(
            session, household_id=other.id, module_key="calendar", enabled=True
        )
        modules.set_user_access(
            session,
            view_only,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        child_preference = get_or_create_preferences(session, user=child_user)
        child_preference.default_timed_rules_json = json.dumps(
            [
                {
                    "id": "child-timed",
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["native_push"],
                }
            ]
        )
        child_preference.default_all_day_rules_json = json.dumps(
            [
                {
                    "id": "child-all-day",
                    "kind": "local_time",
                    "local_time": "18:00",
                    "channels": ["browser_push"],
                }
            ]
        )
        child_preference.categories_json = json.dumps(
            [{"tag": "school", "rules": [{"kind": "none", "channels": ["in_app"]}]}]
        )
        child_preference.upcoming = False
        child_preference.quiet_start = "20:30"
        child_preference.quiet_end = "08:15"
        child_preference.native_push_state = "enabled"
        parent_preference = get_or_create_preferences(session, user=parent)
        session.flush()
        child_member = actor_member(session, child_user)
        outside_member = actor_member(session, outsider)
        roster = list_active_roster(session, actor=parent)
        no_login_member = next(row for row in roster if row.child_id == no_login.id)
        inactive_member = session.scalar(
            select(CalendarMember).where(CalendarMember.child_id == inactive.id)
        )
        parent_member = actor_member(session, parent)
        session.add(
            CalendarReminderMute(
                household_id=home.id,
                user_id=child_user.id,
                event_id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
            )
        )
        session.add(
            CalendarReminderTrigger(
                household_id=home.id,
                user_id=child_user.id,
                event_id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                kind="upcoming",
                channels_json='["native_push"]',
                logical_key="child-reminder-obsolete",
                due_at=datetime.now(UTC) + timedelta(hours=1),
                expires_at=datetime.now(UTC) + timedelta(hours=2),
                event_version=1,
                rule_revision=child_preference.version,
                state="scheduled",
            )
        )
        session.commit()
        ids = {
            "home": home.id,
            "admin": home.owner_user_id,
            "parent": parent.id,
            "view_only": view_only.id,
            "child_user": child_user.id,
            "child_member": child_member.id,
            "outside_member": outside_member.id,
            "no_login_member": no_login_member.id,
            "inactive_member": inactive_member.id,
            "parent_member": parent_member.id,
            "parent_preference_version": parent_preference.version,
        }

    yield factory, ids


def _path(member_id: str) -> str:
    return f"/chore-api/calendar/members/{member_id}/reminder-defaults"


def _changes(*, amount: int = 30) -> dict:
    return {
        "default_timed_rules": [
            {
                "id": "child-timed",
                "kind": "offset",
                "amount": amount,
                "unit": "minutes",
            }
        ],
        "default_all_day_rules": [
            {
                "id": "child-all-day",
                "kind": "local_time",
                "local_time": "17:30",
            }
        ],
    }


def test_parent_updates_only_child_default_times_and_invalidates_old_triggers(
    child_reminder_env,
) -> None:
    factory, ids = child_reminder_env
    with factory() as session:
        parent = session.get(User, ids["parent"])
        defaults = child_reminder_defaults(
            session, actor=parent, member_id=ids["child_member"]
        )
    assert defaults == {
        "member_id": ids["child_member"],
        "display_name": "Mira",
        "version": 1,
        "default_timed_rules": [
            {
                "id": "child-timed",
                "kind": "offset",
                "amount": 15,
                "unit": "minutes",
            }
        ],
        "default_all_day_rules": [
            {
                "id": "child-all-day",
                "kind": "local_time",
                "local_time": "18:00",
            }
        ],
        "timed_opted_out": False,
        "all_day_opted_out": False,
    }
    assert "channel_states" not in defaults
    assert "next_alert" not in defaults

    with factory() as session:
        parent = session.get(User, ids["parent"])
        changed = update_child_reminder_defaults_no_commit(
            session,
            actor=parent,
            member_id=ids["child_member"],
            expected_version=1,
            changes=CalendarChildReminderDefaultChanges.model_validate(_changes()),
        )
        session.commit()
    assert changed["version"] == 2
    assert changed["default_timed_rules"][0]["amount"] == 30

    with factory() as session:
        child = session.get(User, ids["child_user"])
        row = session.get(CalendarReminderPreference, child.id)
        timed = json.loads(row.default_timed_rules_json)
        all_day = json.loads(row.default_all_day_rules_json)
        assert timed[0]["channels"] == ["native_push"]
        assert all_day[0]["channels"] == ["browser_push"]
        assert row.categories_json == json.dumps(
            [{"tag": "school", "rules": [{"kind": "none", "channels": ["in_app"]}]}]
        )
        assert row.upcoming is False
        assert (row.quiet_start, row.quiet_end, row.native_push_state) == (
            "20:30",
            "08:15",
            "enabled",
        )
        assert session.scalar(
            select(CalendarReminderMute).where(CalendarReminderMute.user_id == child.id)
        ) is not None
        trigger = session.scalar(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.user_id == child.id
            )
        )
        assert trigger.state == "invalidated"
        assert trigger.invalidation_reason == "rule_changed"
        parent_preference = session.get(CalendarReminderPreference, ids["parent"])
        assert parent_preference.version == ids["parent_preference_version"]


def test_both_parent_roles_can_read_supervised_defaults(child_reminder_env) -> None:
    factory, ids = child_reminder_env
    with factory() as session:
        admin = session.get(User, ids["admin"])
        parent = session.get(User, ids["parent"])
        assert child_reminder_defaults(
            session, actor=admin, member_id=ids["child_member"]
        )["display_name"] == "Mira"
        assert child_reminder_defaults(
            session, actor=parent, member_id=ids["child_member"]
        )["display_name"] == "Mira"


def test_stale_and_retry_are_scoped_to_actor_target_and_body(child_reminder_env) -> None:
    factory, ids = child_reminder_env
    payload = UpdateCalendarChildReminderDefaultsRequest.model_validate(
        {
            "operation_id": "retry-child-times",
            "expected_version": 1,
            "changes": _changes(amount=45),
        }
    )
    with factory() as session:
        parent = session.get(User, ids["parent"])
        first = patch_child_reminder_defaults(
            payload=payload,
            response=Response(),
            opaque_member_id=ids["child_member"],
            actor=parent,
            session=session,
        )
    assert first["replayed"] is False
    with factory() as session:
        parent = session.get(User, ids["parent"])
        replay = patch_child_reminder_defaults(
            payload=payload,
            response=Response(),
            opaque_member_id=ids["child_member"],
            actor=parent,
            session=session,
        )
        assert replay["replayed"] is True
        reused_payload = UpdateCalendarChildReminderDefaultsRequest.model_validate(
            {
                "operation_id": "retry-child-times",
                "expected_version": 1,
                "changes": _changes(amount=60),
            }
        )
        with pytest.raises(CalendarError) as reused:
            patch_child_reminder_defaults(
                payload=reused_payload,
                response=Response(),
                opaque_member_id=ids["child_member"],
                actor=parent,
                session=session,
            )
        assert reused.value.code == "operation_reused"
        with pytest.raises(CalendarError) as stale:
            update_child_reminder_defaults_no_commit(
                session,
                actor=parent,
                member_id=ids["child_member"],
                expected_version=1,
                changes=CalendarChildReminderDefaultChanges.model_validate(
                    _changes(amount=50)
                ),
            )
        assert stale.value.code == "stale_version"
        assert stale.value.extra == {"current_version": 2}


@pytest.mark.parametrize(
    ("email", "target", "status_code"),
    [
        ("reminder-parent@example.test", "outside_member", 404),
        ("reminder-parent@example.test", "no_login_member", 404),
        ("reminder-parent@example.test", "inactive_member", 404),
        ("reminder-parent@example.test", "parent_member", 404),
        ("reminder-viewer@example.test", "child_member", 403),
        ("mira-reminders@example.test", "child_member", 403),
    ],
)
def test_supervised_defaults_fail_closed_for_unauthorized_targets(
    child_reminder_env, email: str, target: str, status_code: int
) -> None:
    factory, ids = child_reminder_env
    with factory() as session:
        actor = session.scalar(select(User).where(User.email == email))
        with pytest.raises(CalendarError) as denied:
            child_reminder_defaults(session, actor=actor, member_id=ids[target])
        assert denied.value.status_code == status_code


def test_disabled_child_account_and_forged_fields_are_rejected(
    child_reminder_env,
) -> None:
    factory, ids = child_reminder_env
    with pytest.raises(ValidationError):
        UpdateCalendarChildReminderDefaultsRequest.model_validate(
            {
            "operation_id": "force-child-push",
            "expected_version": 1,
            "changes": {
                **_changes(),
                "native_push_state": "enabled",
            },
            }
        )

    with factory() as session:
        child = session.get(User, ids["child_user"])
        ModuleService().set_user_access(
            session, child, "calendar", can_view=False, can_manage=False
        )
        session.commit()
    with factory() as session:
        parent = session.get(User, ids["parent"])
        with pytest.raises(CalendarError) as disabled:
            child_reminder_defaults(
                session, actor=parent, member_id=ids["child_member"]
            )
        assert disabled.value.status_code == 404


def test_explicit_none_and_rule_shape_cannot_be_overridden(child_reminder_env) -> None:
    factory, ids = child_reminder_env
    with factory() as session:
        row = session.get(CalendarReminderPreference, ids["child_user"])
        row.default_timed_rules_json = '[{"kind":"none","channels":["in_app"]}]'
        session.commit()

    with factory() as session:
        parent = session.get(User, ids["parent"])
        current = child_reminder_defaults(
            session, actor=parent, member_id=ids["child_member"]
        )
        assert current["timed_opted_out"] is True
        assert current["default_timed_rules"] == []
        with pytest.raises(CalendarError) as opted_out:
            update_child_reminder_defaults_no_commit(
                session,
                actor=parent,
                member_id=ids["child_member"],
                expected_version=1,
                changes=CalendarChildReminderDefaultChanges.model_validate(
                    {"default_timed_rules": _changes()["default_timed_rules"]}
                ),
            )
        assert opted_out.value.code == "recipient_opted_out"
        with pytest.raises(CalendarError) as changed_kind:
            update_child_reminder_defaults_no_commit(
                session,
                actor=parent,
                member_id=ids["child_member"],
                expected_version=1,
                changes=CalendarChildReminderDefaultChanges.model_validate({
                "default_all_day_rules": [
                    {
                        "id": "child-all-day",
                        "kind": "offset",
                        "amount": 1,
                        "unit": "days",
                    }
                ]
                }),
            )
        assert changed_kind.value.code == "invalid_rule_times"


@pytest.mark.anyio
async def test_mounted_child_reminder_patch_requires_csrf() -> None:
    app = FastAPI()
    app.add_middleware(CsrfProtectionMiddleware)
    path = _path("11111111-1111-1111-1111-111111111111")

    @app.patch(path, status_code=204)
    async def mounted_patch() -> Response:
        return Response(status_code=204)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        client.cookies.set(SESSION_COOKIE_NAME, "synthetic-session")
        denied = await client.patch(path)
        client.cookies.set(CSRF_COOKIE_NAME, "synthetic-csrf")
        allowed = await client.patch(
            path,
            headers={CSRF_HEADER_NAME: "synthetic-csrf"},
        )
    assert denied.status_code == 403
    assert denied.json() == {"detail": "CSRF token missing or invalid."}
    assert allowed.status_code == 204


def test_child_reminder_routes_are_mounted_once_with_get_and_patch() -> None:
    app = create_app()
    mounted = [
        (route.path, route.methods)
        for route in fastapi_routing.iter_route_contexts(app.routes)
        if route.path.endswith("/calendar/members/{opaque_member_id}/reminder-defaults")
    ]
    assert mounted == [
        (
            "/chore-api/calendar/members/{opaque_member_id}/reminder-defaults",
            {"GET"},
        ),
        (
            "/chore-api/calendar/members/{opaque_member_id}/reminder-defaults",
            {"PATCH"},
        ),
    ]
