from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select

from app.models import User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarResource,
)
from app.services.calendar.access import actor_member
from test_calendar_lifecycle_api import lifecycle_api, login, member_ids


def _availability_payload(
    owner_member_id: str, child_member_id: str, car_id: str
) -> dict:
    return {
        "required_member_ids": [child_member_id],
        "optional_member_ids": [],
        "resource_ids": [car_id],
        "driver_member_ids": [owner_member_id],
        "duration_minutes": 60,
        "window_start": "2026-06-01",
        "window_end": "2026-06-04",
        "timezone": "America/Chicago",
        "earliest_local_time": "06:00",
        "latest_local_time": "08:00",
        "preferred_weekdays": [],
        "step_minutes": 15,
        "buffer_before_minutes": 30,
        "buffer_after_minutes": 30,
        "recurrence": {
            "frequency": "daily",
            "end": {"kind": "after_count", "count": 2},
        },
        "proposed_candidate": {
            "time": {
                "all_day": False,
                "start": "2026-06-01T15:00",
                "end": "2026-06-01T16:00",
                "timezone": "America/Chicago",
            },
            "transport_legs": [
                {
                    "driver_member_id": owner_member_id,
                    "kind": "pickup",
                    "start": "2026-06-01T16:00",
                    "end": "2026-06-01T17:00",
                    "timezone": "America/Chicago",
                    "resource_ids": [car_id],
                }
            ],
            "resource_reservations": [
                {
                    "resource_id": car_id,
                    "start": "2026-06-01T15:45",
                    "end": "2026-06-01T16:15",
                    "timezone": "America/Chicago",
                }
            ],
        },
    }


def _event_payload(
    owner_member_id: str,
    child_member_id: str,
    car_id: str,
    *,
    operation_id: str,
    token: str | None,
) -> dict:
    payload = {
        "operation_id": operation_id,
        "event": {
            "title": "Exact afternoon candidate",
            "scope": "selected",
            "time": {
                "all_day": False,
                "start": "2026-06-01T15:00",
                "end": "2026-06-01T16:00",
                "timezone": "America/Chicago",
            },
            "organizer_member_id": owner_member_id,
            "viewer_member_ids": [child_member_id],
            "participants": [
                {"member_id": child_member_id, "role": "required"}
            ],
            "tags": [],
            "recurrence": {
                "frequency": "daily",
                "end": {"kind": "after_count", "count": 2},
            },
            "transport_legs": [
                {
                    "driver_member_id": owner_member_id,
                    "kind": "pickup",
                    "start": "2026-06-01T16:00",
                    "end": "2026-06-01T17:00",
                    "timezone": "America/Chicago",
                    "resource_ids": [car_id],
                }
            ],
            "resource_reservations": [
                {
                    "resource_id": car_id,
                    "start": "2026-06-01T15:45",
                    "end": "2026-06-01T16:15",
                    "timezone": "America/Chicago",
                }
            ],
            "screen_publication": {"mode": "hidden"},
        },
    }
    if token is not None:
        payload["conflict_acknowledgement_token"] = token
    return payload


def test_exact_preview_token_matches_later_transport_and_resource_write(
    lifecycle_api,
) -> None:
    client, factory, ids = lifecycle_api
    headers = login(client, "lifecycle-owner@example.test")
    owner_member_id, child_member_id, _ = member_ids(client)
    with factory() as session:
        owner = session.get(User, ids["owner"])
        owner_member = actor_member(session, owner)
        car = CalendarResource(
            household_id=ids["household"],
            name="Synthetic family car",
            kind="vehicle",
            active=True,
        )
        busy = CalendarEvent(
            household_id=ids["household"],
            created_by_member_id=owner_member.id,
            organizer_member_id=owner_member.id,
            scope="personal",
            title="Private source label",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2026-06-02T14:00",
            end_local="2026-06-02T15:00",
            timezone="America/Chicago",
            start_utc=datetime(2026, 6, 2, 19, tzinfo=UTC),
            end_utc=datetime(2026, 6, 2, 20, tzinfo=UTC),
            tags_json="[]",
            screen_mode="hidden",
            version=1,
        )
        session.add_all((car, busy))
        session.flush()
        session.add_all(
            (
                CalendarEventTransportLeg(
                    event_id=busy.id,
                    household_id=ids["household"],
                    driver_member_id=owner_member.id,
                    kind="pickup",
                    start_local="2026-06-02T16:30",
                    end_local="2026-06-02T17:30",
                    timezone="America/Chicago",
                    resource_ids_json=f'["{car.id}"]',
                ),
                CalendarEventResource(
                    event_id=busy.id,
                    household_id=ids["household"],
                    resource_id=car.id,
                    start_local="2026-06-02T16:05",
                    end_local="2026-06-02T16:10",
                    timezone="America/Chicago",
                ),
            )
        )
        session.commit()
        busy_id = busy.id
        car_id = car.id

    preview = client.post(
        "/chore-api/calendar/availability",
        headers=headers,
        json=_availability_payload(owner_member_id, child_member_id, car_id),
    )
    assert preview.status_code == 200, preview.text
    assert "Private source label" not in preview.text
    assert preview.json()["alternatives"][0]["start"].startswith("2026-06-01T06:")
    assert any(
        item["reason"] == "travel"
        and item["start"].startswith("2026-06-02T16:30")
        for item in preview.json()["conflicts"]
    )
    token = preview.json()["conflict_acknowledgement_token"]

    missing = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=_event_payload(
            owner_member_id,
            child_member_id,
            car_id,
            operation_id="exact-missing-token",
            token=None,
        ),
    )
    assert missing.status_code == 409, missing.text

    with factory() as session:
        busy = session.get(CalendarEvent, busy_id)
        busy.version += 1
        session.commit()
    stale = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=_event_payload(
            owner_member_id,
            child_member_id,
            car_id,
            operation_id="exact-stale-token",
            token=token,
        ),
    )
    assert stale.status_code == 409, stale.text
    assert stale.json()["error"]["code"] == "conflict_changed"

    refreshed = client.post(
        "/chore-api/calendar/availability",
        headers=headers,
        json=_availability_payload(owner_member_id, child_member_id, car_id),
    )
    accepted = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=_event_payload(
            owner_member_id,
            child_member_id,
            car_id,
            operation_id="exact-current-token",
            token=refreshed.json()["conflict_acknowledgement_token"],
        ),
    )
    assert accepted.status_code == 201, accepted.text
    with factory() as session:
        assert session.scalar(
            select(CalendarEvent).where(
                CalendarEvent.title == "Exact afternoon candidate"
            )
        ) is not None
