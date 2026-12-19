from __future__ import annotations

import json
from datetime import UTC, date, datetime, time

from app.models.calendar import (
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarResource,
)
from app.schemas.calendar_schedule import AvailabilityRequest
from app.services.calendar.availability import calculate_availability, recheck_for_write
from app.services.calendar.write_candidates import build_exact_candidates
from app.services.calendar.writing import create_event_no_commit
from app.services.modules import ModuleService
from test_calendar_schedule_service import _event, schedule_session


def test_exact_afternoon_candidate_uses_later_disjoint_intervals_and_rechecks(
    schedule_session,
) -> None:
    session, owner, _, child_user, members = schedule_session
    owner_member = members[("user", owner.id)]
    child_member = members[("child", child_user.child_id)]
    car = CalendarResource(
        household_id=owner.household_id,
        name="Synthetic precise car",
        kind="vehicle",
        active=True,
    )
    busy = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Never returned by availability",
        start=datetime(2026, 6, 2, 14, tzinfo=UTC),
        end=datetime(2026, 6, 2, 15, tzinfo=UTC),
    )
    session.add_all((car, busy))
    session.flush()
    session.add_all(
        (
            CalendarEventTransportLeg(
                event_id=busy.id,
                household_id=owner.household_id,
                driver_member_id=owner_member.id,
                kind="pickup",
                start_local="2026-06-02T16:30",
                end_local="2026-06-02T17:30",
                timezone="UTC",
                resource_ids_json=json.dumps([car.id]),
            ),
            CalendarEventResource(
                event_id=busy.id,
                household_id=owner.household_id,
                resource_id=car.id,
                start_local="2026-06-02T16:05",
                end_local="2026-06-02T16:10",
                timezone="UTC",
            ),
        )
    )
    session.flush()
    proposed = {
        "time": {
            "all_day": False,
            "start": "2026-06-01T15:00",
            "end": "2026-06-01T16:00",
            "timezone": "UTC",
        },
        "transport_legs": [
            {
                "driver_member_id": owner_member.id,
                "kind": "pickup",
                "start": "2026-06-01T16:00",
                "end": "2026-06-01T17:00",
                "timezone": "UTC",
                "resource_ids": [car.id],
            }
        ],
        "resource_reservations": [
            {
                "resource_id": car.id,
                "start": "2026-06-01T15:45",
                "end": "2026-06-01T16:15",
                "timezone": "UTC",
            }
        ],
    }
    recurrence = {
        "frequency": "daily",
        "end": {"kind": "after_count", "count": 2},
    }
    request = AvailabilityRequest.model_validate(
        {
            "required_member_ids": [child_member.id],
            "optional_member_ids": [],
            "resource_ids": [car.id],
            "driver_member_ids": [owner_member.id],
            "duration_minutes": 60,
            "window_start": date(2026, 6, 1),
            "window_end": date(2026, 6, 4),
            "timezone": "UTC",
            "earliest_local_time": time(6),
            "latest_local_time": time(8),
            "preferred_weekdays": [],
            "step_minutes": 15,
            "buffer_before_minutes": 30,
            "buffer_after_minutes": 30,
            "recurrence": recurrence,
            "proposed_candidate": proposed,
        }
    )

    preview = calculate_availability(session, owner, request)

    assert preview["alternatives"][0]["start"].startswith("2026-06-01T06:")
    assert "Never returned" not in repr(preview)
    assert any(
        conflict["reason"] == "travel"
        and conflict["start"].startswith("2026-06-02T16:30")
        for conflict in preview["conflicts"]
    )
    assert any(
        conflict["reason"] == "resource_reserved"
        and conflict["start"].startswith("2026-06-02T16:05")
        for conflict in preview["conflicts"]
    )
    candidates = build_exact_candidates(
        time_value=request.proposed_candidate.time,
        recurrence=request.recurrence,
        required_member_ids=request.required_member_ids,
        optional_member_ids=request.optional_member_ids,
        transport_legs=request.proposed_candidate.transport_legs,
        resource_reservations=request.proposed_candidate.resource_reservations,
    )
    checked = recheck_for_write(
        session,
        owner,
        candidates,
        expected_conflict_token=preview["conflict_acknowledgement_token"],
        allow_overlap=True,
    )
    assert checked.token == preview["conflict_acknowledgement_token"]
    modules = ModuleService()
    modules.ensure_catalog(session)
    modules.set_household_access(
        session,
        household_id=owner.household_id,
        module_key="calendar",
        enabled=True,
    )
    created = create_event_no_commit(
        session,
        actor=owner,
        data={
            "title": "Exact persisted candidate",
            "scope": "selected",
            "time": proposed["time"],
            "organizer_member_id": owner_member.id,
            "viewer_member_ids": [child_member.id],
            "participants": [
                {"member_id": child_member.id, "role": "required"}
            ],
            "tags": [],
            "recurrence": recurrence,
            "transport_legs": proposed["transport_legs"],
            "resource_reservations": proposed["resource_reservations"],
            "screen_publication": {"mode": "hidden"},
        },
        conflict_acknowledgement_token=preview[
            "conflict_acknowledgement_token"
        ],
        record_alerts=False,
    )
    assert created.title == "Exact persisted candidate"
