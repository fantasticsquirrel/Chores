from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest
from sqlalchemy import event as sqlalchemy_event

from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventTransportLeg,
    CalendarRecurrenceException,
)
from app.services.calendar import conflict_discovery
from app.services.calendar.conflict_discovery import (
    ConflictDiscoveryIncomplete,
    discover_conflict_pairs,
)

from test_calendar_conflict_notices import calendar_session


def _recurrence(*, count: int = 2) -> str:
    return json.dumps(
        {
            "frequency": "daily",
            "interval": 1,
            "weekdays": [],
            "month_days": [],
            "ordinal_weekday": None,
            "months": [],
            "end": {"kind": "after_count", "date": None, "count": count},
            "nonexistent_time": "skip",
            "ambiguous_time": "earlier",
            "short_month": "skip",
            "leap_day": "leap_years_only",
            "excluded_dates": [],
            "additional_dates": [],
        }
    )


def _event(
    session,
    members,
    *,
    title: str,
    start: datetime,
    end: datetime,
    participant_role: str | None = "required",
    response: str = "going",
    status: str = "confirmed",
    recurrence: bool = False,
) -> CalendarEvent:
    row = CalendarEvent(
        household_id=1,
        created_by_member_id=members["parent"].id,
        organizer_member_id=members["parent"].id,
        scope="selected",
        title=title,
        status=status,
        busy_mode="busy",
        all_day=False,
        start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
        end_local=end.replace(tzinfo=None).isoformat(timespec="minutes"),
        timezone="UTC",
        start_utc=start,
        end_utc=end,
        recurrence_json=_recurrence() if recurrence else None,
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    session.add(row)
    session.flush()
    if participant_role is not None:
        session.add(
            CalendarEventParticipant(
                event_id=row.id,
                member_id=members["affected"].id,
                household_id=1,
                role=participant_role,
                response=response,
            )
        )
    return row


def _leg(session, event: CalendarEvent, members, *, start: str, end: str) -> None:
    session.add(
        CalendarEventTransportLeg(
            event_id=event.id,
            household_id=1,
            driver_member_id=members["affected"].id,
            kind="dropoff",
            start_local=start,
            end_local=end,
            timezone="UTC",
            resource_ids_json="[]",
        )
    )


def test_driver_leg_from_body_outside_horizon_is_clipped_to_requested_range(
    calendar_session,
) -> None:
    session, _, _, _, members = calendar_session
    transport = _event(
        session,
        members,
        title="Recurring school run",
        start=datetime(2031, 1, 10, 10, tzinfo=UTC),
        end=datetime(2031, 1, 10, 11, tzinfo=UTC),
        participant_role=None,
        recurrence=True,
    )
    _leg(
        session,
        transport,
        members,
        start="2031-01-10T09:30",
        end="2031-01-10T10:00",
    )
    appointment = _event(
        session,
        members,
        title="Appointment crossing the edge",
        start=datetime(2031, 1, 10, 9, 45, tzinfo=UTC),
        end=datetime(2031, 1, 10, 10, 15, tzinfo=UTC),
    )
    session.commit()

    pairs = discover_conflict_pairs(
        session,
        household_id=1,
        range_start=datetime(2031, 1, 10, 9, tzinfo=UTC),
        range_end=datetime(2031, 1, 10, 10, tzinfo=UTC),
    )

    assert len(pairs) == 1
    assert {pairs[0].left.event_id, pairs[0].right.event_id} == {
        transport.id,
        appointment.id,
    }
    assert pairs[0].overlap_start == datetime(2031, 1, 10, 9, 45, tzinfo=UTC)
    assert pairs[0].overlap_end == datetime(2031, 1, 10, 10, tzinfo=UTC)


@pytest.mark.parametrize(
    ("role", "response", "status"),
    [
        ("driver", "going", "tentative"),
        ("driver", "maybe", "confirmed"),
        ("driver", "declined", "confirmed"),
        ("follower", "going", "confirmed"),
        ("optional", "needs_action", "confirmed"),
    ],
)
def test_nonblocking_driver_participation_does_not_create_notice_pair(
    calendar_session, role: str, response: str, status: str
) -> None:
    session, _, _, _, members = calendar_session
    transport = _event(
        session,
        members,
        title="Nonblocking ride",
        start=datetime(2031, 2, 1, 10, tzinfo=UTC),
        end=datetime(2031, 2, 1, 11, tzinfo=UTC),
        participant_role=role,
        response=response,
        status=status,
        recurrence=True,
    )
    _leg(
        session,
        transport,
        members,
        start="2031-02-01T09:30",
        end="2031-02-01T10:00",
    )
    _event(
        session,
        members,
        title="Existing commitment",
        start=datetime(2031, 2, 1, 9, 40, tzinfo=UTC),
        end=datetime(2031, 2, 1, 9, 50, tzinfo=UTC),
    )
    session.commit()

    assert discover_conflict_pairs(
        session,
        household_id=1,
        range_start=datetime(2031, 2, 1, 9, tzinfo=UTC),
        range_end=datetime(2031, 2, 1, 10, tzinfo=UTC),
    ) == []


def test_moved_instances_with_equal_times_keep_original_rsvp_identity(
    calendar_session,
) -> None:
    session, _, _, _, members = calendar_session
    root = _event(
        session,
        members,
        title="Daily lesson",
        start=datetime(2031, 3, 10, 10, tzinfo=UTC),
        end=datetime(2031, 3, 10, 11, tzinfo=UTC),
        recurrence=True,
    )
    moved = _event(
        session,
        members,
        title="Moved sibling occurrence",
        start=datetime(2031, 3, 10, 10, tzinfo=UTC),
        end=datetime(2031, 3, 10, 11, tzinfo=UTC),
    )
    moved.series_parent_id = root.id
    session.add(
        CalendarRecurrenceException(
            event_id=root.id,
            household_id=1,
            original_occurrence_key="2031-03-11T10:00",
            action="override",
            override_event_id=moved.id,
        )
    )
    session.add(
        CalendarEventOccurrenceResponse(
            event_id=root.id,
            member_id=members["affected"].id,
            household_id=1,
            original_occurrence_key="2031-03-11T10:00",
            response="maybe",
            responded_at=datetime(2031, 3, 1, tzinfo=UTC),
        )
    )
    other = _event(
        session,
        members,
        title="Overlapping one-off",
        start=datetime(2031, 3, 10, 10, 30, tzinfo=UTC),
        end=datetime(2031, 3, 10, 10, 45, tzinfo=UTC),
    )
    session.commit()

    pairs = discover_conflict_pairs(
        session,
        household_id=1,
        range_start=datetime(2031, 3, 10, tzinfo=UTC),
        range_end=datetime(2031, 3, 11, tzinfo=UTC),
    )

    assert len(pairs) == 1
    identities = {pairs[0].left.identity, pairs[0].right.identity}
    assert (root.id, "2031-03-10T10:00") in identities
    assert (root.id, "2031-03-11T10:00") not in identities
    assert any(identity[0] == other.id for identity in identities)


def test_membership_windows_are_loaded_once_for_many_collisions(
    calendar_session,
) -> None:
    session, _, _, _, members = calendar_session
    for index in range(4):
        _event(
            session,
            members,
            title=f"Overlap {index}",
            start=datetime(2031, 4, 1, 10, tzinfo=UTC),
            end=datetime(2031, 4, 1, 11, tzinfo=UTC),
            recurrence=index == 0,
        )
    session.commit()
    session.info.pop("calendar_membership_zones", None)
    reads = 0

    def count_window_reads(_connection, _cursor, statement, *_args):
        nonlocal reads
        if statement.lstrip().upper().startswith("SELECT") and (
            "calendar_member_windows" in statement.lower()
        ):
            reads += 1

    sqlalchemy_event.listen(session.bind, "before_cursor_execute", count_window_reads)
    try:
        pairs = discover_conflict_pairs(
            session,
            household_id=1,
            range_start=datetime(2031, 4, 1, tzinfo=UTC),
            range_end=datetime(2031, 4, 2, tzinfo=UTC),
        )
    finally:
        sqlalchemy_event.remove(
            session.bind, "before_cursor_execute", count_window_reads
        )

    assert len(pairs) == 3
    assert reads == 1


def test_dense_pair_result_fails_closed_before_returning_partial_data(
    calendar_session, monkeypatch: pytest.MonkeyPatch
) -> None:
    session, _, _, _, members = calendar_session
    for index in range(3):
        _event(
            session,
            members,
            title=f"Dense {index}",
            start=datetime(2031, 5, 1, 10, tzinfo=UTC),
            end=datetime(2031, 5, 1, 11, tzinfo=UTC),
            recurrence=index == 0,
        )
    session.commit()
    monkeypatch.setattr(conflict_discovery, "MAX_DISCOVERY_PAIRS", 1)

    with pytest.raises(ConflictDiscoveryIncomplete, match="pair_result_limit"):
        discover_conflict_pairs(
            session,
            household_id=1,
            range_start=datetime(2031, 5, 1, tzinfo=UTC),
            range_end=datetime(2031, 5, 2, tzinfo=UTC),
        )
