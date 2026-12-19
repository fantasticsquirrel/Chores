from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models.calendar import CalendarMutationReceipt
from app.models.calendar_alerts import CalendarReminderMute, CalendarReminderPreference
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.security import hash_password
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.members import sync_household_members
from app.services.modules import ModuleService


PASSWORD = "calendar-child-reminders-http-password"


@pytest.fixture
def child_reminders_http_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    database_path = tmp_path / "calendar-child-reminders-http.sqlite"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{database_path}")
    monkeypatch.setenv("SECRET_KEY", "h" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    settings = get_settings()
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)

    with factory() as session:
        password_hash = hash_password(PASSWORD)
        home = Household(
            id=1,
            name="Reminder HTTP home",
            timezone="Europe/Berlin",
            owner_user_id=1,
        )
        other_home = Household(
            id=2,
            name="Other reminder HTTP home",
            timezone="UTC",
            owner_user_id=4,
        )
        session.add_all((home, other_home))
        session.flush()
        child = Child(id=1, household_id=1, name="Mira", active=True)
        other_child = Child(id=2, household_id=2, name="Outside", active=True)
        session.add_all((child, other_child))
        session.flush()
        parent = User(
            id=1,
            household_id=1,
            email="reminder-http-parent@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT_ADMIN,
            active=True,
        )
        view_only = User(
            id=2,
            household_id=1,
            email="reminder-http-viewer@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT,
            active=True,
        )
        child_user = User(
            id=3,
            household_id=1,
            email="reminder-http-child@example.test",
            password_hash=password_hash,
            role=UserRole.CHILD,
            child_id=child.id,
            active=True,
        )
        other_parent = User(
            id=4,
            household_id=2,
            email="reminder-http-other-parent@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT_ADMIN,
            active=True,
        )
        other_child_user = User(
            id=5,
            household_id=2,
            email="reminder-http-other-child@example.test",
            password_hash=password_hash,
            role=UserRole.CHILD,
            child_id=other_child.id,
            active=True,
        )
        session.add_all(
            (parent, view_only, child_user, other_parent, other_child_user)
        )
        session.flush()

        modules = ModuleService()
        modules.ensure_catalog(session)
        for household_id in (home.id, other_home.id):
            modules.set_household_access(
                session,
                household_id=household_id,
                module_key="calendar",
                enabled=True,
            )
        modules.set_user_access(
            session,
            view_only,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        modules.set_user_access(
            session,
            child_user,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        modules.set_user_access(
            session,
            other_child_user,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        home_members = sync_household_members(session, household_id=home.id)
        other_members = sync_household_members(session, household_id=other_home.id)
        child_member = next(
            member for member in home_members if member.child_id == child.id
        )
        other_member = next(
            member for member in other_members if member.child_id == other_child.id
        )

        preference = get_or_create_preferences(session, user=child_user)
        preference.default_timed_rules_json = json.dumps(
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
        preference.default_all_day_rules_json = json.dumps(
            [
                {
                    "id": "child-all-day",
                    "kind": "local_time",
                    "local_time": "18:00",
                    "channels": ["browser_push"],
                }
            ]
        )
        preference.categories_json = json.dumps(
            [
                {
                    "tag": "school",
                    "rules": [{"kind": "none", "channels": ["in_app"]}],
                }
            ]
        )
        preference.invitations = False
        preference.upcoming = False
        preference.request_decisions = True
        preference.changes = False
        preference.cancellations = True
        preference.conflict_alerts = False
        preference.morning_digest = True
        preference.weekly_digest = False
        preference.quiet_enabled = True
        preference.quiet_start = "20:30"
        preference.quiet_end = "08:15"
        preference.quiet_timezone = "Europe/Berlin"
        preference.browser_push_state = "permission_denied"
        preference.native_push_state = "enabled"
        mute = CalendarReminderMute(
            household_id=home.id,
            user_id=child_user.id,
            event_id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        )
        session.add(mute)
        session.commit()
        ids = {
            "parent": parent.id,
            "child_user": child_user.id,
            "child_member": child_member.id,
            "other_member": other_member.id,
        }

    with TestClient(create_app()) as client:
        yield client, factory, ids
    get_settings.cache_clear()


def _login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login",
        json={"email": email, "password": PASSWORD},
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def _path(member_id: str) -> str:
    return f"/chore-api/calendar/members/{member_id}/reminder-defaults"


def _payload(
    *,
    operation_id: str = "update-child-reminder-times",
    expected_version: int = 1,
    amount: int = 45,
) -> dict:
    return {
        "operation_id": operation_id,
        "expected_version": expected_version,
        "changes": {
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
        },
    }


def _stored_state(factory, child_user_id: int) -> dict:
    with factory() as session:
        preference = session.get(CalendarReminderPreference, child_user_id)
        assert preference is not None
        mutes = list(
            session.scalars(
                select(CalendarReminderMute)
                .where(CalendarReminderMute.user_id == child_user_id)
                .order_by(CalendarReminderMute.id)
            )
        )
        return {
            "version": preference.version,
            "timed": json.loads(preference.default_timed_rules_json),
            "all_day": json.loads(preference.default_all_day_rules_json),
            "categories": json.loads(preference.categories_json),
            "consent_and_opt_outs": {
                "invitations": preference.invitations,
                "upcoming": preference.upcoming,
                "request_decisions": preference.request_decisions,
                "changes": preference.changes,
                "cancellations": preference.cancellations,
                "conflict_alerts": preference.conflict_alerts,
                "morning_digest": preference.morning_digest,
                "weekly_digest": preference.weekly_digest,
                "browser_push_state": preference.browser_push_state,
                "native_push_state": preference.native_push_state,
            },
            "quiet_hours": {
                "enabled": preference.quiet_enabled,
                "start": preference.quiet_start,
                "end": preference.quiet_end,
                "timezone": preference.quiet_timezone,
            },
            "mutes": [(mute.id, mute.event_id) for mute in mutes],
            "receipts": session.scalar(
                select(func.count(CalendarMutationReceipt.id)).where(
                    CalendarMutationReceipt.action
                    == "child_reminder_defaults.update"
                )
            ),
        }


def test_fully_mounted_supervised_child_reminder_defaults_http(
    child_reminders_http_api,
) -> None:
    client, factory, ids = child_reminders_http_api
    path = _path(ids["child_member"])
    parent_headers = _login(client, "reminder-http-parent@example.test")

    initial = _stored_state(factory, ids["child_user"])
    fetched = client.get(path)
    assert fetched.status_code == 200, fetched.text
    assert fetched.headers["cache-control"] == "private, no-store"
    expected_defaults = {
        "member_id": ids["child_member"],
        "display_name": "Mira",
        "version": 1,
        "default_timed_rules": [
            {
                "id": "child-timed",
                "kind": "offset",
                "amount": 15,
                "unit": "minutes",
                "local_time": None,
            }
        ],
        "default_all_day_rules": [
            {
                "id": "child-all-day",
                "kind": "local_time",
                "amount": None,
                "unit": None,
                "local_time": "18:00",
            }
        ],
        "timed_opted_out": False,
        "all_day_opted_out": False,
    }
    assert fetched.json() == {"defaults": expected_defaults}

    payload = _payload()
    csrf_denied = client.patch(path, json=payload)
    assert csrf_denied.status_code == 403, csrf_denied.text
    assert csrf_denied.json() == {"detail": "CSRF token missing or invalid."}
    assert _stored_state(factory, ids["child_user"]) == initial

    updated = client.patch(path, headers=parent_headers, json=payload)
    assert updated.status_code == 200, updated.text
    assert updated.headers["cache-control"] == "private, no-store"
    updated_defaults = {
        **expected_defaults,
        "version": 2,
        "default_timed_rules": [
            {
                "id": "child-timed",
                "kind": "offset",
                "amount": 45,
                "unit": "minutes",
                "local_time": None,
            }
        ],
        "default_all_day_rules": [
            {
                "id": "child-all-day",
                "kind": "local_time",
                "amount": None,
                "unit": None,
                "local_time": "17:30",
            }
        ],
    }
    expected_mutation = {
        "result": updated_defaults,
        "operation_id": payload["operation_id"],
        "replayed": False,
        "affected_dates": [],
    }
    assert updated.json() == expected_mutation

    replayed = client.patch(path, headers=parent_headers, json=payload)
    assert replayed.status_code == 200, replayed.text
    assert replayed.headers["cache-control"] == "private, no-store"
    assert replayed.json() == {**expected_mutation, "replayed": True}

    body_mismatch = client.patch(
        path,
        headers=parent_headers,
        json=_payload(amount=60),
    )
    assert body_mismatch.status_code == 409, body_mismatch.text
    assert body_mismatch.json()["error"]["code"] == "operation_reused"
    stale = client.patch(
        path,
        headers=parent_headers,
        json=_payload(operation_id="stale-child-reminder-times"),
    )
    assert stale.status_code == 409, stale.text
    assert stale.json()["error"] == {
        "code": "stale_version",
        "message": "Child reminder defaults changed before this request.",
        "current_version": 2,
    }

    stored = _stored_state(factory, ids["child_user"])
    assert stored["version"] == 2
    assert stored["timed"] == [
        {
            "id": "child-timed",
            "kind": "offset",
            "amount": 45,
            "unit": "minutes",
            "channels": ["native_push"],
        }
    ]
    assert stored["all_day"] == [
        {
            "id": "child-all-day",
            "kind": "local_time",
            "local_time": "17:30",
            "channels": ["browser_push"],
        }
    ]
    for protected_field in (
        "categories",
        "consent_and_opt_outs",
        "quiet_hours",
        "mutes",
    ):
        assert stored[protected_field] == initial[protected_field]
    assert stored["receipts"] == 1

    outside_target = client.get(_path(ids["other_member"]))
    assert outside_target.status_code == 404, outside_target.text
    assert outside_target.json()["error"]["code"] == "not_found"

    _login(client, "reminder-http-other-parent@example.test")
    outside_household = client.get(path)
    assert outside_household.status_code == 404, outside_household.text
    assert outside_household.json()["error"]["code"] == "not_found"

    _login(client, "reminder-http-viewer@example.test")
    missing_manage_access = client.get(path)
    assert missing_manage_access.status_code == 403, missing_manage_access.text
    assert missing_manage_access.json() == {
        "detail": "Module management access denied."
    }

    _login(client, "reminder-http-child@example.test")
    child_role = client.get(path)
    assert child_role.status_code == 403, child_role.text
    assert child_role.json() == {"detail": "Forbidden."}

    parent_headers = _login(client, "reminder-http-parent@example.test")
    with factory() as session:
        child_user = session.get(User, ids["child_user"])
        assert child_user is not None
        ModuleService().set_user_access(
            session,
            child_user,
            "calendar",
            can_view=False,
            can_manage=False,
        )
        session.commit()
    replay_after_revocation = client.patch(
        path,
        headers=parent_headers,
        json=payload,
    )
    assert replay_after_revocation.status_code == 404, replay_after_revocation.text
    assert replay_after_revocation.json()["error"]["code"] == "not_found"
    assert _stored_state(factory, ids["child_user"]) == stored
