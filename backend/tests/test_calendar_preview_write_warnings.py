from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from app.models.calendar import (
    CalendarEvent, CalendarEventOccurrenceResponse, CalendarEventParticipant,
)
from app.models.notifications import Notification
from app.schemas.calendar import EventWrite
from app.services.calendar.access import CalendarError
from app.services.calendar.availability import calculate_availability
from app.services.calendar.requests_publication import availability_request_for_event
from app.services.calendar.writing import create_event_no_commit
from test_calendar_conflict_notices import (
    _event_payload, _linked_notifications, calendar_session,
)
from test_calendar_rolling_conflicts import _recurrence


def _preview(session, parent, payload):
    request = availability_request_for_event(
        payload, source_event_id=None, source_expected_version=None
    )
    assert request is not None
    return calculate_availability(session, parent, request)


def _warning_token(preview, private_title: str) -> str:
    assert preview["checked_horizon"]["complete"] is True
    assert preview["conflicts"]
    assert {item["severity"] for item in preview["conflicts"]} == {"warning"}
    assert {item["label"] for item in preview["conflicts"]} == {"Busy"}
    assert private_title not in repr(preview)
    token = preview["conflict_acknowledgement_token"]
    assert isinstance(token, str)
    return token


def _participant(session, event, member_id):
    row = session.scalar(select(CalendarEventParticipant).where(
        CalendarEventParticipant.event_id == event.id,
        CalendarEventParticipant.member_id == member_id,
    ))
    assert row is not None
    return row


def _warning_source(session, parent, members, kind: str):
    weekly = kind == "weekly_occurrence_maybe"
    start = "2027-01-04T10:00" if weekly else "2027-01-15T10:00"
    end = "2027-01-04T11:00" if weekly else "2027-01-15T11:00"
    title = f"Private {kind} source"
    data = _event_payload(members, title=title, start=start, end=end)
    if kind == "optional_unanswered":
        data["participants"][0]["role"] = "optional"
    if weekly:
        data["recurrence"] = _recurrence(weekdays=["MO"], count=20)
    event = create_event_no_commit(
        session, actor=parent, data=EventWrite.model_validate(data)
    )
    participant = _participant(session, event, members["affected"].id)
    if kind == "maybe":
        participant.response = "maybe"
    elif kind == "status_tentative":
        event.status = "tentative"
    elif kind == "busy_tentative":
        event.busy_mode = "tentative"
    elif weekly:
        session.add(CalendarEventOccurrenceResponse(
            event_id=event.id,
            member_id=members["affected"].id,
            household_id=event.household_id,
            original_occurrence_key="2027-04-05T10:00",
            response="maybe",
            responded_at=datetime(2027, 1, 5, tzinfo=UTC),
        ))
    session.commit()
    candidate = _event_payload(
        members,
        title=f"Required overlap {kind}",
        start="2027-04-05T10:30" if weekly else "2027-01-15T10:30",
        end="2027-04-05T11:30" if weekly else "2027-01-15T11:30",
    )
    return event, candidate


@pytest.mark.parametrize("kind", [
    "optional_unanswered", "maybe", "status_tentative", "busy_tentative",
    "weekly_occurrence_maybe",
])
def test_required_warning_preview_token_saves_without_conflict_notice(
    calendar_session, kind: str
) -> None:
    session, parent, _, _, members = calendar_session
    existing, candidate = _warning_source(session, parent, members, kind)
    token = _warning_token(_preview(session, parent, candidate), existing.title)
    saved = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(candidate),
        conflict_acknowledgement_token=token,
    )
    session.flush()
    assert not any(
        row.category == "calendar_conflict"
        for row in _linked_notifications(session, saved.id)
    )


def test_warning_token_stales_then_fresh_blocking_token_notifies_once(
    calendar_session,
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    existing, candidate = _warning_source(
        session, parent, members, "optional_unanswered"
    )
    candidate["title"] = "Required stale-token overlap"
    candidate["viewer_member_ids"].append(members["sibling"].id)
    candidate["participants"].append({
        "member_id": members["sibling"].id, "role": "required"
    })
    stale = _warning_token(_preview(session, parent, candidate), existing.title)
    _participant(session, existing, members["affected"].id).response = "going"
    session.commit()

    with pytest.raises(CalendarError) as changed:
        create_event_no_commit(
            session,
            actor=parent,
            data=EventWrite.model_validate(candidate),
            conflict_acknowledgement_token=stale,
        )
    assert (changed.value.code, changed.value.status_code) == (
        "conflict_changed", 409
    )
    session.rollback()
    assert session.scalar(select(CalendarEvent.id).where(
        CalendarEvent.title == candidate["title"]
    )) is None
    assert not any(
        row.category == "calendar_conflict"
        for row in session.scalars(select(Notification))
    )

    fresh = _preview(session, parent, candidate)
    assert fresh["checked_horizon"]["complete"] is True
    assert {item["severity"] for item in fresh["conflicts"]} == {"blocking"}
    saved = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(candidate),
        conflict_acknowledgement_token=fresh["conflict_acknowledgement_token"],
    )
    session.flush()
    notices = [row for row in _linked_notifications(session, saved.id)
               if row.category == "calendar_conflict"]
    assert [(row.user_id, row.title, row.body) for row in notices] == [(
        affected_user.id,
        "Calendar conflict",
        "A calendar item overlaps another item on your schedule.",
    )]
    assert sibling_user.id not in {row.user_id for row in notices}


def test_new_optional_participant_overlap_stays_warning_only(calendar_session) -> None:
    session, parent, _, _, members = calendar_session
    existing, candidate = _warning_source(session, parent, members, "required_going")
    candidate["participants"][0]["role"] = "optional"
    token = _warning_token(_preview(session, parent, candidate), existing.title)
    saved = create_event_no_commit(
        session, actor=parent, data=EventWrite.model_validate(candidate),
        conflict_acknowledgement_token=token,
    )
    session.flush()
    assert not any(row.category == "calendar_conflict"
                   for row in _linked_notifications(session, saved.id))
