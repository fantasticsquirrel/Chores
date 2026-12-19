from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models import Child, User
from app.models.calendar import CalendarEvent, CalendarEventParticipant
from app.models.enums import UserRole
from app.security import hash_password
from app.services.calendar.access import actor_member, sync_household_members
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-lifecycle-password"


@pytest.fixture
def lifecycle_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    database_url = f"sqlite:///{tmp_path / 'calendar-lifecycle-api.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(database_url)
    with factory() as session:
        household = household_with_owner(session, name="API home", timezone="America/Chicago")
        owner = session.scalar(select(User).where(User.id == household.owner_user_id))
        owner.email = "lifecycle-owner@example.test"
        owner.password_hash = hash_password(PASSWORD)
        second_parent = User(
            household_id=household.id,
            email="lifecycle-second@example.test",
            password_hash=hash_password(PASSWORD),
            role=UserRole.PARENT,
        )
        child = Child(household_id=household.id, name="Sam", active=True)
        session.add_all((second_parent, child))
        session.flush()
        service = ModuleService()
        service.ensure_catalog(session)
        service.set_household_access(
            session, household_id=household.id, module_key="calendar", enabled=True
        )
        sync_household_members(session, household_id=household.id)
        session.commit()
        ids = {
            "household": household.id,
            "owner": owner.id,
            "second_parent": second_parent.id,
            "child": child.id,
        }
    with TestClient(create_app()) as client:
        yield client, factory, ids


def login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def member_ids(client: TestClient) -> tuple[str, str, str]:
    rows = client.get("/chore-api/calendar/members").json()["members"]
    owner = next(row["id"] for row in rows if row["is_self"])
    child = next(row["id"] for row in rows if row["kind"] == "child")
    second = next(
        row["id"]
        for row in rows
        if row["kind"] == "parent" and row["id"] != owner
    )
    return owner, child, second


def preview_payload() -> dict:
    return {
        "time": {
            "all_day": False,
            "start": "2026-03-07T02:30",
            "end": "2026-03-07T03:30",
            "timezone": "America/Chicago",
        },
        "recurrence": {
            "frequency": "daily",
            "end": {"kind": "after_count", "count": 3},
        },
        "timezone": "America/Chicago",
        "count": 3,
    }


def test_mounted_recurrence_preview_csrf_and_module_guards(lifecycle_api) -> None:
    client, factory, ids = lifecycle_api
    headers = login(client, "lifecycle-owner@example.test")
    missing_csrf = client.post(
        "/chore-api/calendar/recurrence/preview", json=preview_payload()
    )
    assert missing_csrf.status_code == 403

    response = client.post(
        "/chore-api/calendar/recurrence/preview",
        json=preview_payload(),
        headers=headers,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"occurrences", "warnings", "checked_through"}
    assert [row["start"] for row in body["occurrences"]] == [
        "2026-03-07T02:30",
        "2026-03-09T02:30",
        "2026-03-10T02:30",
    ]
    assert any(
        warning["code"] == "nonexistent_time_skipped"
        and warning["date"] == "2026-03-08"
        for warning in body["warnings"]
    )
    assert body["checked_through"] == "2026-03-10"

    with factory() as session:
        ModuleService().set_household_access(
            session,
            household_id=ids["household"],
            module_key="calendar",
            enabled=False,
        )
        session.commit()
    denied = client.post(
        "/chore-api/calendar/recurrence/preview",
        json=preview_payload(),
        headers=headers,
    )
    assert denied.status_code == 403


def test_mounted_availability_never_returns_private_titles(lifecycle_api) -> None:
    client, factory, ids = lifecycle_api
    headers = login(client, "lifecycle-owner@example.test")
    _, _, second_member_id = member_ids(client)
    with factory() as session:
        second = session.get(User, ids["second_parent"])
        second_member = actor_member(session, second)
        private = CalendarEvent(
            household_id=ids["household"],
            created_by_member_id=second_member.id,
            organizer_member_id=second_member.id,
            scope="personal",
            title="Private medical title",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2026-06-01T16:00",
            end_local="2026-06-01T17:00",
            timezone="America/Chicago",
            start_utc=datetime(2026, 6, 1, 21, tzinfo=UTC),
            end_utc=datetime(2026, 6, 1, 22, tzinfo=UTC),
            tags_json="[]",
            screen_mode="hidden",
            version=1,
        )
        session.add(private)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=private.id,
                household_id=private.household_id,
                member_id=second_member.id,
                role="required",
                response="going",
            )
        )
        session.commit()
    response = client.post(
        "/chore-api/calendar/availability",
        headers=headers,
        json={
            "required_member_ids": [second_member_id],
            "optional_member_ids": [],
            "resource_ids": [],
            "driver_member_ids": [],
            "duration_minutes": 60,
            "window_start": "2026-06-01",
            "window_end": "2026-06-02",
            "timezone": "America/Chicago",
            "earliest_local_time": "16:00",
            "latest_local_time": "18:00",
            "preferred_weekdays": [],
            "step_minutes": 15,
            "buffer_before_minutes": 0,
            "buffer_after_minutes": 0,
        },
    )
    assert response.status_code == 200, response.text
    assert "Private medical title" not in response.text
    assert response.json()["conflicts"][0]["label"] == "Availability unknown"


def recurring_event_payload(
    owner_member_id: str,
    child_member_id: str,
    *,
    operation_id: str,
    token: str | None = None,
) -> dict:
    result = {
        "operation_id": operation_id,
        "event": {
            "title": "Recurring candidate",
            "scope": "selected",
            "time": {
                "all_day": False,
                "start": "2026-06-01T09:00",
                "end": "2026-06-01T10:00",
                "timezone": "America/Chicago",
            },
            "organizer_member_id": owner_member_id,
            "viewer_member_ids": [child_member_id],
            "participants": [{"member_id": child_member_id, "role": "required"}],
            "tags": [],
            "recurrence": {
                "frequency": "daily",
                "end": {"kind": "after_count", "count": 3},
            },
            "screen_publication": {"mode": "hidden"},
        },
    }
    if token is not None:
        result["conflict_acknowledgement_token"] = token
    return result


def test_http_recurring_conflict_tokens_are_current_and_candidate_bound(lifecycle_api) -> None:
    client, factory, ids = lifecycle_api
    headers = login(client, "lifecycle-owner@example.test")
    owner_member_id, child_member_id, _ = member_ids(client)
    with factory() as session:
        owner = session.get(User, ids["owner"])
        owner_member = actor_member(session, owner)
        busy = CalendarEvent(
            household_id=ids["household"],
            created_by_member_id=owner_member.id,
            organizer_member_id=owner_member.id,
            scope="selected",
            title="Existing later conflict",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2026-06-02T09:00",
            end_local="2026-06-02T10:00",
            timezone="America/Chicago",
            start_utc=datetime(2026, 6, 2, 14, tzinfo=UTC),
            end_utc=datetime(2026, 6, 2, 15, tzinfo=UTC),
            tags_json="[]",
            screen_mode="hidden",
            version=1,
        )
        session.add(busy)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=busy.id,
                household_id=busy.household_id,
                member_id=child_member_id,
                role="required",
                response="going",
            )
        )
        session.commit()
        busy_id = busy.id

    availability = client.post(
        "/chore-api/calendar/availability",
        headers=headers,
        json={
            "required_member_ids": [child_member_id],
            "optional_member_ids": [],
            "resource_ids": [],
            "driver_member_ids": [],
            "duration_minutes": 60,
            "window_start": "2026-06-01",
            "window_end": "2026-06-04",
            "timezone": "America/Chicago",
            "earliest_local_time": "09:00",
            "latest_local_time": "10:00",
            "preferred_weekdays": [],
            "step_minutes": 15,
            "buffer_before_minutes": 0,
            "buffer_after_minutes": 0,
            "recurrence": {
                "frequency": "daily",
                "end": {"kind": "after_count", "count": 3},
            },
        },
    )
    assert availability.status_code == 200, availability.text
    assert any(
        conflict["start"].startswith("2026-06-02T09:00")
        for conflict in availability.json()["conflicts"]
    )
    token = availability.json()["conflict_acknowledgement_token"]

    missing = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=recurring_event_payload(
            owner_member_id, child_member_id, operation_id="missing-token"
        ),
    )
    assert missing.status_code == 409
    forged = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=recurring_event_payload(
            owner_member_id,
            child_member_id,
            operation_id="forged-token",
            token="unrelated-token",
        ),
    )
    assert forged.status_code == 409
    with factory() as session:
        assert session.scalar(
            select(func.count(CalendarEvent.id)).where(
                CalendarEvent.title == "Recurring candidate"
            )
        ) == 0

    accepted = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=recurring_event_payload(
            owner_member_id,
            child_member_id,
            operation_id="valid-token",
            token=token,
        ),
    )
    assert accepted.status_code == 201, accepted.text

    with factory() as session:
        busy = session.get(CalendarEvent, busy_id)
        busy.version += 1
        session.commit()
    changed = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=recurring_event_payload(
            owner_member_id,
            child_member_id,
            operation_id="stale-token",
            token=token,
        ),
    )
    assert changed.status_code == 409
    assert changed.json()["error"]["code"] == "conflict_changed"
