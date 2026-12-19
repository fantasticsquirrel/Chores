from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models import CalendarRequest, Child, User
from app.models.enums import UserRole
from app.security import hash_password
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-request-password"


@pytest.fixture
def requests_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'requests-api.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "r" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Requests API home", timezone="Europe/Berlin"
        )
        child = Child(household_id=household.id, name="Alex", active=True)
        sibling = Child(household_id=household.id, name="Riley", active=True)
        session.add_all((child, sibling))
        session.flush()
        users = (
            User(
                household_id=household.id,
                email="reviewer@example.test",
                role=UserRole.PARENT_ADMIN,
                password_hash=hash_password(PASSWORD),
            ),
            User(
                household_id=household.id,
                email="alex-request@example.test",
                role=UserRole.CHILD,
                child_id=child.id,
                password_hash=hash_password(PASSWORD),
            ),
            User(
                household_id=household.id,
                email="riley-request@example.test",
                role=UserRole.CHILD,
                child_id=sibling.id,
                password_hash=hash_password(PASSWORD),
            ),
        )
        session.add_all(users)
        session.flush()
        service = ModuleService()
        service.ensure_catalog(session)
        service.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        session.commit()
    with TestClient(create_app()) as client:
        yield client


def login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def test_child_request_parent_approval_and_sibling_privacy_over_real_http(
    requests_api: TestClient,
) -> None:
    child_headers = login(requests_api, "alex-request@example.test")
    members = requests_api.get("/chore-api/calendar/members")
    assert members.status_code == 200, members.text
    child_member = next(
        item for item in members.json()["members"] if item["display_name"] == "Alex"
    )
    start = (datetime.now(UTC) + timedelta(days=4)).replace(
        hour=16, minute=0, second=0, microsecond=0
    )
    created = requests_api.post(
        "/chore-api/calendar/requests",
        headers=child_headers,
        json={
            "operation_id": "http-request-create",
            "kind": "new_event",
            "proposal": {
                "title": "Swimming",
                "time": {
                    "all_day": False,
                    "start": start.replace(tzinfo=None).isoformat(timespec="minutes"),
                    "end": (start + timedelta(hours=1)).replace(tzinfo=None).isoformat(timespec="minutes"),
                    "timezone": "UTC",
                },
                "requested_scope": "family",
                "suggested_member_ids": [child_member["id"]],
                "duration_minutes": 60,
                "public_description": "Public description",
                "needs_ride": False,
                "recurrence": None,
                "private_fields_present": True,
            },
            "requester_note": "Parents only",
        },
    )
    assert created.status_code == 201, created.text
    created_request = created.json()["result"]["request"]
    assert created_request["proposal"]["duration_minutes"] == 60
    assert created_request["proposal"]["public_description"] == "Public description"
    request_id = created_request["id"]

    parent_headers = login(requests_api, "reviewer@example.test")
    pending = requests_api.get(
        "/chore-api/calendar/requests", params={"state": "pending"}
    )
    assert [item["id"] for item in pending.json()["items"]] == [request_id]
    assert pending.json()["items"][0]["proposal"]["duration_minutes"] == 60
    assert (
        pending.json()["items"][0]["proposal"]["public_description"]
        == "Public description"
    )
    approved = requests_api.post(
        f"/chore-api/calendar/requests/{request_id}/decision",
        headers=parent_headers,
        json={
            "operation_id": "http-request-approve",
            "expected_version": 1,
            "decision": "approve",
        },
    )
    assert approved.status_code == 200, approved.text
    body = approved.json()
    assert body["result"]["request"]["state"] == "approved"
    assert body["result"]["published_event"]["scope"] == "family"
    assert body["result"]["published_event"]["description"] == "Public description"
    assert "private_notes" not in body["result"]["published_event"]
    assert "reminder_rules" not in body["result"]["published_event"]

    login(requests_api, "riley-request@example.test")
    sibling_probe = requests_api.get(
        f"/chore-api/calendar/requests/{request_id}"
    )
    assert sibling_probe.status_code == 404
    assert sibling_probe.json()["error"]["code"] == "not_found"


def test_optional_proposal_nulls_are_omitted_from_create_list_and_detail_responses(
    requests_api: TestClient,
) -> None:
    child_headers = login(requests_api, "alex-request@example.test")
    members = requests_api.get("/chore-api/calendar/members")
    assert members.status_code == 200, members.text
    child_member = next(
        item for item in members.json()["members"] if item["display_name"] == "Alex"
    )
    start = (datetime.now(UTC) + timedelta(days=5)).replace(
        hour=17, minute=0, second=0, microsecond=0
    )
    payload = {
        "operation_id": "http-request-optional-projection",
        "kind": "new_event",
        "proposal": {
            "title": "Library visit",
            "time": {
                "all_day": False,
                "start": start.replace(tzinfo=None).isoformat(timespec="minutes"),
                "end": (start + timedelta(hours=1))
                .replace(tzinfo=None)
                .isoformat(timespec="minutes"),
                "timezone": "UTC",
            },
            "requested_scope": "personal",
            "suggested_member_ids": [child_member["id"]],
            "needs_ride": False,
            "recurrence": None,
            "private_fields_present": False,
        },
    }

    created = requests_api.post(
        "/chore-api/calendar/requests", headers=child_headers, json=payload
    )
    assert created.status_code == 201, created.text
    created_body = created.json()
    assert created_body["replayed"] is False
    created_request = created_body["result"]["request"]
    request_id = created_request["id"]
    _assert_optional_proposal_projection(created_request)

    replayed = requests_api.post(
        "/chore-api/calendar/requests", headers=child_headers, json=payload
    )
    assert replayed.status_code == 201, replayed.text
    assert replayed.json()["replayed"] is True
    assert replayed.json()["result"]["request"]["id"] == request_id
    _assert_optional_proposal_projection(replayed.json()["result"]["request"])

    listed = requests_api.get(
        "/chore-api/calendar/requests", params={"state": "pending"}
    )
    assert listed.status_code == 200, listed.text
    assert [item["id"] for item in listed.json()["items"]] == [request_id]
    _assert_optional_proposal_projection(listed.json()["items"][0])

    detailed = requests_api.get(f"/chore-api/calendar/requests/{request_id}")
    assert detailed.status_code == 200, detailed.text
    _assert_optional_proposal_projection(detailed.json()["request"])

    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        stored = session.get(CalendarRequest, request_id)
        assert stored is not None
        assert stored.proposal["duration_minutes"] is None
        assert stored.proposal["public_description"] is None
        assert stored.proposal["recurrence"] is None


def _assert_optional_proposal_projection(request: dict) -> None:
    proposal = request["proposal"]
    assert set(proposal) == {
        "title",
        "time",
        "requested_scope",
        "suggested_member_ids",
        "needs_ride",
        "recurrence",
        "private_fields_present",
    }
    assert proposal["recurrence"] is None
    assert proposal["title"] == "Library visit"
    assert proposal["requested_scope"] == "personal"
    assert proposal["suggested_member_ids"] == [request["requester_member"]["id"]]
    assert proposal["needs_ride"] is False
    assert proposal["private_fields_present"] is False
    assert not {
        "source_event_id",
        "source_event_version",
        "original_occurrence_key",
        "recurrence_scope",
        "requester_note",
        "decision_note",
        "decided_at",
        "published_event_id",
    }.intersection(request)
