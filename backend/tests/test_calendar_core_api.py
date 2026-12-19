from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models import Child, HouseholdModuleAccess, User
from app.models.enums import UserRole
from app.security import hash_password
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-test-password"


@pytest.fixture
def calendar_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "c" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Calendar home", timezone="Europe/Berlin")
        other_household = household_with_owner(session, name="Other home", timezone="UTC")
        sam = Child(household_id=household.id, name="Sam", active=True)
        jo = Child(household_id=household.id, name="Jo", active=True)
        outsider_child = Child(household_id=other_household.id, name="Outsider", active=True)
        session.add_all((sam, jo, outsider_child))
        session.flush()
        parent = User(
            household_id=household.id,
            email="calendar-parent@example.test",
            role=UserRole.PARENT,
            password_hash=hash_password(PASSWORD),
        )
        sam_user = User(
            household_id=household.id,
            email="sam@example.test",
            role=UserRole.CHILD,
            child_id=sam.id,
            password_hash=hash_password(PASSWORD),
        )
        jo_user = User(
            household_id=household.id,
            email="jo@example.test",
            role=UserRole.CHILD,
            child_id=jo.id,
            password_hash=hash_password(PASSWORD),
        )
        outsider = User(
            household_id=other_household.id,
            email="calendar-outsider@example.test",
            role=UserRole.PARENT,
            password_hash=hash_password(PASSWORD),
        )
        session.add_all((parent, sam_user, jo_user, outsider))
        session.flush()
        service = ModuleService()
        service.ensure_catalog(session)
        service.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        service.set_household_access(
            session,
            household_id=other_household.id,
            module_key="calendar",
            enabled=True,
        )
        session.commit()
        ids = {
            "household": household.id,
            "other_household": other_household.id,
            "parent": parent.id,
            "sam_user": sam_user.id,
            "jo_user": jo_user.id,
            "outsider": outsider.id,
        }

    with TestClient(create_app()) as client:
        yield client, factory, ids


def _login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def _members(client: TestClient) -> list[dict]:
    response = client.get("/chore-api/calendar/members")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["timezone"] == "Europe/Berlin"
    assert all(member["id"].count("-") == 4 for member in body["members"])
    return body["members"]


def _self_member(members: list[dict]) -> dict:
    return next(member for member in members if member["is_self"])


def _child_member(members: list[dict], name: str) -> dict:
    return next(
        member
        for member in members
        if member["kind"] == "child" and member["display_name"] == name
    )


def _event_payload(parent_id: str, sam_id: str) -> dict:
    return {
        "operation_id": "create-library-club",
        "event": {
            "title": "Library club",
            "scope": "selected",
            "time": {
                "all_day": False,
                "start": "2026-12-22T15:30",
                "end": "2026-12-22T17:00",
                "timezone": "Europe/Berlin",
            },
            "organizer_member_id": parent_id,
            "viewer_member_ids": [sam_id],
            "participants": [{"member_id": sam_id, "role": "required"}],
            "guests": [],
            "description": "Weekly reading group",
            "private_notes": "Parent-only pickup details",
            "tags": ["school"],
            "busy_mode": "busy",
            "recurrence": None,
            "transport_legs": [],
            "resource_reservations": [],
            "reminder_rules": [],
            "screen_publication": {"mode": "hidden"},
            "source_links": [],
        },
    }


def test_module_activation_is_explicit_and_missing_row_denies(calendar_env) -> None:
    client, factory, ids = calendar_env
    _login(client, "calendar-parent@example.test")
    assert client.get("/chore-api/calendar/members").status_code == 200
    with factory() as session:
        row = session.get(
            HouseholdModuleAccess,
            {"household_id": ids["household"], "module_key": "calendar"},
        )
        session.delete(row)
        session.commit()
    denied = client.get("/chore-api/calendar/members")
    assert denied.status_code == 403
    assert denied.json()["detail"] == "Module access denied."


def test_selected_event_crud_visibility_rsvp_and_recovery(calendar_env) -> None:
    client, _, _ = calendar_env
    parent_headers = _login(client, "calendar-parent@example.test")
    members = _members(client)
    payload = _event_payload(
        _self_member(members)["id"], _child_member(members, "Sam")["id"]
    )

    created = client.post(
        "/chore-api/calendar/events", json=payload, headers=parent_headers
    )
    assert created.status_code == 201, created.text
    result = created.json()
    assert result["operation_id"] == payload["operation_id"]
    assert result["replayed"] is False
    event = result["result"]["event"]
    assert event["version"] == 1
    assert event["private_notes"] == "Parent-only pickup details"
    event_id = event["id"]

    replay = client.post(
        "/chore-api/calendar/events", json=payload, headers=parent_headers
    )
    assert replay.status_code == 201
    assert replay.json()["replayed"] is True
    assert replay.json()["result"]["event"]["id"] == event_id
    reused = client.post(
        "/chore-api/calendar/events",
        json={**payload, "event": {**payload["event"], "title": "Changed"}},
        headers=parent_headers,
    )
    assert reused.status_code == 409
    assert reused.json()["error"]["code"] == "operation_reused"

    _login(client, "sam@example.test")
    child_detail = client.get(f"/chore-api/calendar/events/{event_id}")
    assert child_detail.status_code == 200
    assert "private_notes" not in child_detail.json()["event"]
    assert "reminder_rules" not in child_detail.json()["event"]
    child_range = client.get(
        "/chore-api/calendar/range",
        params={"start": "2026-12-01", "end": "2027-01-01", "timezone": "Europe/Berlin"},
    )
    assert [item["event_id"] for item in child_range.json()["occurrences"]] == [event_id]

    _login(client, "jo@example.test")
    assert client.get(f"/chore-api/calendar/events/{event_id}").status_code == 404
    assert client.get(
        "/chore-api/calendar/search",
        params={"q": "Library", "timezone": "Europe/Berlin"},
    ).json()["items"] == []

    parent_headers = _login(client, "calendar-parent@example.test")
    invalid_zero_version = client.patch(
        f"/chore-api/calendar/events/{event_id}",
        json={
            "operation_id": "stale-update",
            "expected_version": 0,
            "edit_scope": "series",
            "changes": {"title": "Stale"},
        },
        headers=parent_headers,
    )
    assert invalid_zero_version.status_code == 422

    updated = client.patch(
        f"/chore-api/calendar/events/{event_id}",
        json={
            "operation_id": "valid-update",
            "expected_version": 1,
            "edit_scope": "series",
            "changes": {"title": "Library and makers club"},
        },
        headers=parent_headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["result"]["event"]["version"] == 2

    stale = client.patch(
        f"/chore-api/calendar/events/{event_id}",
        json={
            "operation_id": "stale-update-after-valid-update",
            "expected_version": 1,
            "edit_scope": "series",
            "changes": {"title": "Stale"},
        },
        headers=parent_headers,
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "stale_version"
    preserved = client.get(f"/chore-api/calendar/events/{event_id}")
    assert preserved.status_code == 200
    assert preserved.json()["event"]["version"] == 2
    assert preserved.json()["event"]["title"] == "Library and makers club"

    sam_headers = _login(client, "sam@example.test")
    rsvp = client.post(
        f"/chore-api/calendar/events/{event_id}/rsvp",
        json={
            "operation_id": "sam-going",
            "expected_version": 2,
            "response": "going",
            "comment": "See you there",
        },
        headers=sam_headers,
    )
    assert rsvp.status_code == 200, rsvp.text
    child_event = rsvp.json()["result"]["event"]
    sam = next(
        item
        for item in child_event["participants"]
        if item["member_id"] == _child_member(members, "Sam")["id"]
    )
    assert sam["response"] == "going"
    assert sam["response_comment"] == "See you there"

    parent_headers = _login(client, "calendar-parent@example.test")
    deleted = client.request(
        "DELETE",
        f"/chore-api/calendar/events/{event_id}",
        json={"operation_id": "delete-event", "expected_version": 3, "edit_scope": "series"},
        headers=parent_headers,
    )
    assert deleted.status_code == 200
    assert client.get(f"/chore-api/calendar/events/{event_id}").status_code == 404
    restored = client.post(
        f"/chore-api/calendar/events/{event_id}/restore",
        json={"operation_id": "restore-event", "expected_version": 4, "edit_scope": "series"},
        headers=parent_headers,
    )
    assert restored.status_code == 200
    assert restored.json()["result"]["event"]["version"] == 5


def test_range_bounds_and_cross_household_member_ids_fail_closed(calendar_env) -> None:
    client, _, _ = calendar_env
    headers = _login(client, "calendar-parent@example.test")
    members = _members(client)
    too_large = client.get(
        "/chore-api/calendar/range",
        params={"start": "2026-01-01", "end": "2026-04-01", "timezone": "UTC"},
    )
    assert too_large.status_code == 422

    _login(client, "calendar-outsider@example.test")
    outsider_members = client.get("/chore-api/calendar/members").json()["members"]
    outsider_id = outsider_members[0]["id"]
    headers = _login(client, "calendar-parent@example.test")
    payload = _event_payload(_self_member(members)["id"], outsider_id)
    forged = client.post(
        "/chore-api/calendar/events", json=payload, headers=headers
    )
    assert forged.status_code == 404


def test_child_can_create_only_own_personal_event(calendar_env) -> None:
    client, _, _ = calendar_env
    headers = _login(client, "sam@example.test")
    members = _members(client)
    sam_id = _self_member(members)["id"]
    payload = _event_payload(sam_id, sam_id)
    payload["operation_id"] = "sam-personal"
    payload["event"].update(
        {
            "scope": "personal",
            "viewer_member_ids": [],
            "private_notes": "Sam private",
        }
    )
    own = client.post("/chore-api/calendar/events", json=payload, headers=headers)
    assert own.status_code == 201, own.text

    payload["operation_id"] = "sam-family"
    payload["event"]["scope"] = "family"
    forbidden = client.post("/chore-api/calendar/events", json=payload, headers=headers)
    assert forbidden.status_code == 403
