from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
)
from app.models.calendar_requests import CalendarRequest, CalendarRequestOperation
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.modules import UserModuleAccess
from app.models.notifications import Notification
from app.schemas.calendar_requests import DecideCalendarRequest
from app.security import hash_password
from app.services.calendar.members import sync_household_members
from app.services.calendar.requests_validation import (
    canonical_request_hash,
    proposal_start_at,
)
from app.services.modules import ModuleService


PASSWORD = "calendar-approval-live-password"


@pytest.fixture
def approval_live_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    database_path = tmp_path / "calendar-approval-live.sqlite"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{database_path}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    settings = get_settings()
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)

    with factory() as session:
        password_hash = hash_password(PASSWORD)
        home = Household(
            id=1,
            name="Approval home",
            timezone="Europe/Berlin",
            owner_user_id=1,
        )
        other_home = Household(
            id=2,
            name="Other home",
            timezone="Europe/Berlin",
            owner_user_id=5,
        )
        session.add_all((home, other_home))
        admin = User(
            id=1,
            household_id=1,
            email="admin-approval@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT_ADMIN,
            active=True,
        )
        other = User(
            id=5,
            household_id=2,
            email="other-approval@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT_ADMIN,
            active=True,
        )
        session.add_all((admin, other))
        session.flush()
        sam_child = Child(id=1, household_id=1, name="Sam", active=True)
        sibling_child = Child(id=2, household_id=1, name="Jo", active=True)
        session.add_all((sam_child, sibling_child))
        session.flush()
        second_parent = User(
            id=2,
            household_id=1,
            email="second-approval@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT,
            active=True,
        )
        sam = User(
            id=3,
            household_id=1,
            email="sam-approval@example.test",
            password_hash=password_hash,
            role=UserRole.CHILD,
            child_id=1,
            active=True,
        )
        sibling = User(
            id=4,
            household_id=1,
            email="jo-approval@example.test",
            password_hash=password_hash,
            role=UserRole.CHILD,
            child_id=2,
            active=True,
        )
        session.add_all((second_parent, sam, sibling))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        for household_id in (1, 2):
            modules.set_household_access(
                session, household_id=household_id, module_key="calendar", enabled=True
            )
        for user, can_manage in (
            (admin, True),
            (second_parent, True),
            (sam, True),
            (sibling, False),
            (other, True),
        ):
            modules.set_user_access(
                session, user, "calendar", can_view=True, can_manage=can_manage
            )
        members = sync_household_members(session, household_id=1)
        other_members = sync_household_members(session, household_id=2)
        by_child = {member.child_id: member for member in members if member.child_id}
        by_user = {member.user_id: member for member in members if member.user_id}
        session.commit()
        ids = {
            "sam_member": by_child[1].id,
            "sibling_member": by_child[2].id,
            "admin_member": by_user[1].id,
            "second_parent_member": by_user[2].id,
            "other_member": other_members[0].id,
            "sam_user": sam.id,
            "second_parent_user": second_parent.id,
        }

    with TestClient(create_app()) as client:
        yield client, factory, ids


def login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def create_personal_promotion(
    client: TestClient, sam_member_id: str
) -> tuple[dict, dict, dict]:
    child_headers = login(client, "sam-approval@example.test")
    event_day = datetime.now(ZoneInfo("Europe/Berlin")).date() + timedelta(days=14)
    start = f"{event_day.isoformat()}T18:00"
    end = f"{event_day.isoformat()}T19:00"
    personal_payload = {
        "operation_id": "sam-personal-event",
        "event": {
            "title": "Sam share request",
            "scope": "personal",
            "time": {
                "all_day": False,
                "start": start,
                "end": end,
                "timezone": "Europe/Berlin",
            },
            "viewer_member_ids": [],
            "participants": [{"member_id": sam_member_id, "role": "required"}],
            "guests": [],
            "description": "Public lesson description",
            "private_notes": "Sam's private draft note",
            "place": "Private study address",
            "directions_url": "https://example.test/private-directions",
            "meeting_url": "https://example.test/private-meeting",
            "color": None,
            "tags": [],
            "busy_mode": "busy",
            "recurrence": None,
            "transport_legs": [],
            "resource_reservations": [],
            "reminder_rules": [
                {
                    "kind": "offset",
                    "amount": 30,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ],
            "screen_publication": {"mode": "hidden"},
            "school_link": None,
            "source_links": [],
        },
        "conflict_acknowledgement_token": None,
    }
    created_event = client.post(
        "/chore-api/calendar/events", headers=child_headers, json=personal_payload
    )
    assert created_event.status_code == 201, created_event.text
    event = created_event.json()["result"]["event"]
    assert event["viewers"] == []
    assert event["participants"] == [
        {"member_id": sam_member_id, "role": "required", "response": "needs_action"}
    ]

    request_payload = {
        "operation_id": "sam-promote-request",
        "kind": "promote_event",
        "source_event_id": event["id"],
        "source_event_version": event["version"],
        "original_occurrence_key": None,
        "recurrence_scope": None,
        "proposal": {
            "title": "Sam share request",
            "time": personal_payload["event"]["time"],
            "requested_scope": "selected",
            "suggested_member_ids": [sam_member_id],
            "duration_minutes": 60,
            "public_description": "Public lesson description",
            "needs_ride": False,
            "recurrence": None,
            "private_fields_present": True,
        },
        "requester_note": None,
    }
    created_request = client.post(
        "/chore-api/calendar/requests", headers=child_headers, json=request_payload
    )
    assert created_request.status_code == 201, created_request.text
    request = created_request.json()["result"]["request"]
    return event, request, personal_payload


def approval_event(request: dict, sam_member_id: str) -> dict:
    return {
        "title": request["proposal"]["title"],
        "scope": "selected",
        "time": request["proposal"]["time"],
        "viewer_member_ids": [sam_member_id],
        "participants": [{"member_id": sam_member_id, "role": "required"}],
        "guests": [],
        "description": request["proposal"]["public_description"],
        "tags": [],
        "busy_mode": "busy",
        "recurrence": None,
        "transport_legs": [],
        "resource_reservations": [],
        "reminder_rules": [],
        "screen_publication": {"mode": "hidden"},
        "school_link": None,
        "source_links": [],
    }


def decision_payload(request: dict, event: dict, sam_member_id: str) -> dict:
    return {
        "operation_id": "second-parent-approve",
        "expected_version": request["version"],
        "decision": "edit_and_approve",
        "source_event_expected_version": event["version"],
        "published_event": approval_event(request, sam_member_id),
        "decision_note": None,
        "conflict_acknowledgement_token": None,
    }


def test_parent_can_create_selected_event_for_only_supervised_child(
    approval_live_api,
) -> None:
    client, _, ids = approval_live_api
    parent_headers = login(client, "second-approval@example.test")
    event_day = datetime.now(ZoneInfo("Europe/Berlin")).date() + timedelta(days=14)
    created = client.post(
        "/chore-api/calendar/events",
        headers=parent_headers,
        json={
            "operation_id": "parent-child-only-selected",
            "event": {
                "title": "Homeschool literature",
                "scope": "selected",
                "time": {
                    "all_day": False,
                    "start": f"{event_day.isoformat()}T15:30",
                    "end": f"{event_day.isoformat()}T17:00",
                    "timezone": "Europe/Berlin",
                },
                "viewer_member_ids": [ids["sam_member"]],
                "participants": [
                    {"member_id": ids["sam_member"], "role": "required"}
                ],
                "guests": [],
                "description": None,
                "private_notes": None,
                "place": None,
                "directions_url": None,
                "meeting_url": None,
                "color": None,
                "tags": ["Homeschool"],
                "busy_mode": "busy",
                "recurrence": None,
                "transport_legs": [],
                "resource_reservations": [],
                "reminder_rules": [],
                "screen_publication": {"mode": "hidden"},
                "school_link": None,
                "source_links": [],
            },
            "conflict_acknowledgement_token": None,
        },
    )
    assert created.status_code == 201, created.text
    packed = created.json()["result"]["event"]
    assert packed["viewers"] == [{"member_id": ids["sam_member"]}]
    assert [item["member_id"] for item in packed["participants"]] == [
        ids["sam_member"]
    ]
    assert ids["second_parent_member"] not in {
        item["member_id"] for item in packed["viewers"]
    }
    assert packed["tags"] == ["Homeschool"]


def test_second_parent_promotes_child_personal_event_once_over_mounted_api(
    approval_live_api,
) -> None:
    client, factory, ids = approval_live_api
    event, request, _ = create_personal_promotion(client, ids["sam_member"])

    def persisted_state(session) -> dict[str, tuple[tuple[tuple[str, object], ...], ...]]:
        def rows(model) -> tuple[tuple[tuple[str, object], ...], ...]:
            records = session.scalars(
                select(model).order_by(*model.__table__.primary_key.columns)
            ).all()
            return tuple(
                tuple(
                    (column.name, getattr(record, column.name))
                    for column in model.__table__.columns
                )
                for record in records
            )

        return {
            "events": rows(CalendarEvent),
            "requests": rows(CalendarRequest),
            "operations": rows(CalendarRequestOperation),
            "notifications": rows(Notification),
        }

    parent_headers = login(client, "second-approval@example.test")
    pending = client.get(
        "/chore-api/calendar/requests", params={"state": "pending"}
    )
    assert pending.status_code == 200, pending.text
    assert [item["id"] for item in pending.json()["items"]] == [request["id"]]
    candidate = approval_event(request, ids["sam_member"])
    preview = client.post(
        "/chore-api/calendar/availability",
        headers=parent_headers,
        json={
            "required_member_ids": [ids["sam_member"]],
            "optional_member_ids": [],
            "resource_ids": [],
            "driver_member_ids": [],
            "duration_minutes": 60,
            "window_start": request["proposal"]["time"]["start"][:10],
            "window_end": (
                datetime.fromisoformat(request["proposal"]["time"]["start"]).date()
                + timedelta(days=1)
            ).isoformat(),
            "timezone": "Europe/Berlin",
            "earliest_local_time": "18:00",
            "latest_local_time": "19:00",
            "preferred_weekdays": [],
            "step_minutes": 15,
            "buffer_before_minutes": 0,
            "buffer_after_minutes": 0,
            "exclude": {
                "event_id": event["id"],
                "original_occurrence_key": None,
                "expected_version": event["version"],
            },
            "proposed_candidate": {
                "time": candidate["time"],
                "busy_mode": "busy",
                "transport_legs": [],
                "resource_reservations": [],
            },
        },
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["conflicts"] == []
    assert preview.json()["checked_horizon"]["complete"] is True

    payload = decision_payload(request, event, ids["sam_member"])
    expected_create_hash = canonical_request_hash(
        {
            "kind": "promote_event",
            "proposal": request["proposal"],
            "requester_note": None,
            "expires_at": proposal_start_at(request["proposal"]),
            "source_event_id": event["id"],
            "source_event_version": event["version"],
            "original_occurrence_key": None,
            "recurrence_scope": None,
        }
    )
    validated_decision = DecideCalendarRequest.model_validate(payload)
    assert validated_decision.published_event is not None
    expected_decision_hash = canonical_request_hash(
        {
            "request_id": request["id"],
            "expected_version": request["version"],
            "decision": payload["decision"],
            "source_event_expected_version": event["version"],
            "published_event": validated_decision.published_event.model_dump(mode="json"),
            "decision_note": None,
            "conflict_acknowledgement_token": None,
        }
    )
    with factory() as session:
        stored_event = session.get(CalendarEvent, event["id"])
        stored_request = session.get(CalendarRequest, request["id"])
        operations = session.scalars(
            select(CalendarRequestOperation).order_by(CalendarRequestOperation.id)
        ).all()
        notices = session.scalars(
            select(Notification).order_by(Notification.id)
        ).all()
        assert stored_event is not None and stored_event.scope == "personal"
        assert stored_event.version == event["version"]
        assert stored_request is not None and stored_request.state == "pending"
        assert stored_request.version == request["version"]
        assert stored_request.published_event_id is None
        assert session.scalar(select(func.count(CalendarEvent.id))) == 1
        assert session.scalar(select(func.count(CalendarRequest.id))) == 1
        assert len(operations) == 1
        creation_operation = operations[0]
        assert (
            creation_operation.household_id,
            creation_operation.actor_user_id,
            creation_operation.action,
            creation_operation.operation_id,
            creation_operation.request_id,
        ) == (
            1,
            ids["sam_user"],
            "create",
            "sam-promote-request",
            request["id"],
        )
        assert creation_operation.request_hash == expected_create_hash
        assert creation_operation.completed_at is not None
        assert creation_operation.completed_at >= creation_operation.created_at
        assert creation_operation.response_json == {
            "request_id": request["id"],
            "published_event": None,
        }
        assert session.scalar(
            select(func.count(CalendarRequestOperation.id)).where(
                CalendarRequestOperation.action == "create",
                CalendarRequestOperation.completed_at.is_not(None),
            )
        ) == 1
        assert session.scalar(
            select(func.count(CalendarRequestOperation.id)).where(
                CalendarRequestOperation.action == "decision"
            )
        ) == 0
        assert len(notices) == 2
        assert [notice.user_id for notice in notices] == [1, 2]
        assert [notice.dedup_key for notice in notices] == [
            f"calendar:request:{request['id']}:v1:created:1",
            f"calendar:request:{request['id']}:v1:created:2",
        ]
        before_csrf_rejection = persisted_state(session)

    csrf_rejected = client.post(
        f"/chore-api/calendar/requests/{request['id']}/decision",
        json=payload,
    )
    assert csrf_rejected.status_code == 403, csrf_rejected.text
    assert csrf_rejected.json()["detail"] == "CSRF token missing or invalid."
    with factory() as session:
        unchanged_event = session.get(CalendarEvent, event["id"])
        unchanged_request = session.get(CalendarRequest, request["id"])
        assert unchanged_event is not None and unchanged_event.scope == "personal"
        assert unchanged_event.version == event["version"]
        assert unchanged_request is not None and unchanged_request.state == "pending"
        assert unchanged_request.version == request["version"]
        assert unchanged_request.published_event_id is None
        assert persisted_state(session) == before_csrf_rejection
        assert session.scalar(select(func.count(CalendarEvent.id))) == 1
        assert session.scalar(select(func.count(CalendarRequest.id))) == 1
        assert session.scalar(select(func.count(CalendarRequestOperation.id))) == 1
        assert session.scalar(
            select(func.count(CalendarRequestOperation.id)).where(
                CalendarRequestOperation.action == "decision"
            )
        ) == 0
        assert session.scalar(select(func.count(Notification.id))) == 2

    approved = client.post(
        f"/chore-api/calendar/requests/{request['id']}/decision",
        headers=parent_headers,
        json=payload,
    )
    assert approved.status_code == 200, approved.text
    approved_body = approved.json()
    assert approved_body["operation_id"] == payload["operation_id"]
    assert approved_body["replayed"] is False
    assert approved_body["affected_dates"] == [
        request["proposal"]["time"]["start"][:10]
    ]
    result = approved_body["result"]
    assert result["request"]["state"] == "approved"
    assert result["published_event"]["id"] == event["id"]
    assert result["published_event"]["viewers"] == [
        {"member_id": ids["sam_member"]}
    ]
    assert [
        {key: item[key] for key in ("member_id", "role")}
        for item in result["published_event"]["participants"]
    ] == [{"member_id": ids["sam_member"], "role": "required"}]
    assert ids["second_parent_member"] not in {
        item["member_id"] for item in result["published_event"]["viewers"]
    }
    private_keys = {
        "private_notes",
        "reminder_rules",
        "directions_url",
        "meeting_url",
    }
    assert not private_keys.intersection(result["published_event"])

    replay = client.post(
        f"/chore-api/calendar/requests/{request['id']}/decision",
        headers=parent_headers,
        json=payload,
    )
    assert replay.status_code == 200, replay.text
    replay_body = replay.json()
    assert replay_body == {**approved_body, "replayed": True}

    for email in ("admin-approval@example.test", "second-approval@example.test"):
        login(client, email)
        detail = client.get(f"/chore-api/calendar/events/{event['id']}")
        assert detail.status_code == 200, detail.text
        packed = detail.json()["event"]
        assert "update" in packed["allowed_actions"]
        assert not private_keys.intersection(packed)

    for email in ("jo-approval@example.test", "other-approval@example.test"):
        login(client, email)
        hidden = client.get(f"/chore-api/calendar/events/{event['id']}")
        assert hidden.status_code == 404, hidden.text

    with factory() as session:
        stored = session.get(CalendarEvent, event["id"])
        stored_request = session.get(CalendarRequest, request["id"])
        assert session.scalar(select(func.count(CalendarEvent.id))) == 1
        assert stored_request.state == "approved"
        assert stored_request.published_event_id == event["id"]
        assert stored.scope == "selected"
        assert stored.created_by_member_id == ids["sam_member"]
        assert stored.private_notes == "Sam's private draft note"
        assert "offset" in stored.reminder_rules_json
        assert stored.directions_url == "https://example.test/private-directions"
        assert stored.meeting_url == "https://example.test/private-meeting"
        assert session.scalars(
            select(CalendarEventGrant).where(CalendarEventGrant.event_id == event["id"])
        ).all()[0].member_id == ids["sam_member"]
        participants = session.scalars(
            select(CalendarEventParticipant).where(
                CalendarEventParticipant.event_id == event["id"]
            )
        ).all()
        assert [(row.member_id, row.role) for row in participants] == [
            (ids["sam_member"], "required")
        ]
        operations = session.scalars(
            select(CalendarRequestOperation).order_by(CalendarRequestOperation.id)
        ).all()
        assert len(operations) == 2
        assert tuple(
            (column.name, getattr(operations[0], column.name))
            for column in CalendarRequestOperation.__table__.columns
        ) == before_csrf_rejection["operations"][0]
        decision_operation = operations[1]
        assert (
            decision_operation.household_id,
            decision_operation.actor_user_id,
            decision_operation.action,
            decision_operation.operation_id,
            decision_operation.request_id,
        ) == (
            1,
            ids["second_parent_user"],
            "decision",
            payload["operation_id"],
            request["id"],
        )
        assert decision_operation.request_hash == expected_decision_hash
        assert decision_operation.completed_at is not None
        assert decision_operation.completed_at >= decision_operation.created_at
        assert decision_operation.response_json == {
            "request_id": request["id"],
            "published_event": result["published_event"],
        }
        assert session.scalar(
            select(func.count(CalendarRequestOperation.id)).where(
                CalendarRequestOperation.completed_at.is_not(None)
            )
        ) == 2
        assert session.scalar(
            select(func.count(CalendarRequestOperation.id)).where(
                CalendarRequestOperation.action == "decision",
                CalendarRequestOperation.completed_at.is_not(None),
            )
        ) == 1
        notices = session.scalars(
            select(Notification).order_by(Notification.user_id)
        ).all()
        assert [notice.user_id for notice in notices] == [1, 1, 2, 3]
        assert len({notice.dedup_key for notice in notices}) == 4
        assert all(
            "private" not in f"{notice.title} {notice.body}".lower()
            for notice in notices
        )


@pytest.mark.parametrize("invalid_requester", ["inactive", "unlinked", "revoked"])
def test_promotion_rechecks_original_requester_and_rolls_back_atomically(
    approval_live_api, invalid_requester: str
) -> None:
    client, factory, ids = approval_live_api
    event, request, _ = create_personal_promotion(client, ids["sam_member"])
    with factory() as session:
        sam = session.get(User, ids["sam_user"])
        assert sam is not None
        if invalid_requester == "inactive":
            sam.active = False
        elif invalid_requester == "unlinked":
            child = session.get(Child, sam.child_id)
            assert child is not None
            child.household_id = 2
        else:
            grant = session.get(
                UserModuleAccess, {"user_id": sam.id, "module_key": "calendar"}
            )
            assert grant is not None
            grant.can_view = False
            grant.can_manage = False
        session.commit()

    parent_headers = login(client, "second-approval@example.test")
    denied = client.post(
        f"/chore-api/calendar/requests/{request['id']}/decision",
        headers=parent_headers,
        json=decision_payload(request, event, ids["sam_member"]),
    )
    assert denied.status_code == 404, denied.text
    assert denied.json()["error"]["code"] == "not_found"
    with factory() as session:
        stored = session.get(CalendarEvent, event["id"])
        stored_request = session.get(CalendarRequest, request["id"])
        assert stored.scope == "personal"
        assert stored.version == event["version"]
        assert stored_request.state == "pending"
        assert stored_request.version == request["version"]
        assert stored_request.published_event_id is None
        assert session.scalar(
            select(func.count(CalendarRequestOperation.id)).where(
                CalendarRequestOperation.action == "decision"
            )
        ) == 0
        # The two pending-request notices remain; the failed decision adds none.
        assert session.scalar(select(func.count(Notification.id))) == 2
