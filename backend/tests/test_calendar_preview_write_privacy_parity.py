from __future__ import annotations

from datetime import UTC, datetime, time

import pytest

from app.models.calendar import CalendarEventParticipant
from app.services.calendar.availability import calculate_availability, recheck_for_write
from app.services.calendar.availability_core import (
    AvailabilityChangedError,
    CandidateInterval,
)
from app.services.calendar.schedule import ScheduleConflictError
from test_calendar_schedule_service import _event, _request, schedule_session


def test_hidden_parent_busy_projection_matches_write_and_privacy_changes_stale(
    schedule_session,
) -> None:
    session, owner, second_parent, _, members = schedule_session
    second_member = members[("user", second_parent.id)]
    source = _event(
        household_id=owner.household_id,
        creator_id=second_member.id,
        title="Private undisclosed appointment",
        start=datetime(2026, 6, 1, 16, tzinfo=UTC),
        end=datetime(2026, 6, 1, 17, tzinfo=UTC),
        scope="personal",
    )
    session.add(source)
    session.flush()
    session.add(
        CalendarEventParticipant(
            event_id=source.id,
            household_id=owner.household_id,
            member_id=second_member.id,
            role="required",
            response="going",
        )
    )
    session.commit()
    candidate = CandidateInterval(
        datetime(2026, 6, 1, 16, tzinfo=UTC),
        datetime(2026, 6, 1, 17, tzinfo=UTC),
        required_subject_ids=(second_member.id,),
    )

    hidden = calculate_availability(
        session, owner, _request(second_member.id, start=time(16))
    )
    assert hidden["conflicts"][0]["severity"] == "unknown"
    assert source.title not in repr(hidden)
    with pytest.raises(ScheduleConflictError, match="unknown availability"):
        recheck_for_write(
            session,
            owner,
            candidate,
            expected_conflict_token=hidden["conflict_acknowledgement_token"],
            allow_overlap=True,
        )

    source.scope = "selected"
    source.version += 1
    session.commit()
    with pytest.raises(AvailabilityChangedError):
        recheck_for_write(
            session,
            owner,
            candidate,
            expected_conflict_token=hidden["conflict_acknowledgement_token"],
            allow_overlap=True,
        )
    shared = calculate_availability(
        session, owner, _request(second_member.id, start=time(16))
    )
    checked = recheck_for_write(
        session,
        owner,
        candidate,
        expected_conflict_token=shared["conflict_acknowledgement_token"],
        allow_overlap=True,
    )
    assert checked.token == shared["conflict_acknowledgement_token"]

    source.scope = "personal"
    source.version += 1
    session.commit()
    with pytest.raises(AvailabilityChangedError):
        recheck_for_write(
            session,
            owner,
            candidate,
            expected_conflict_token=shared["conflict_acknowledgement_token"],
            allow_overlap=True,
        )
