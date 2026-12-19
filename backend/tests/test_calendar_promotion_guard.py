from __future__ import annotations

from copy import deepcopy
from datetime import datetime
import json
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.api.calendar import event_detail
from app.models.calendar import (
    CalendarEvent,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.calendar_requests import CalendarRequest
from app.models.identity import User
from app.schemas.calendar import EventChanges, EventWrite
from app.schemas.calendar_requests import CreateCalendarRequest
from app.services.calendar.access import CalendarError
from app.services.calendar.requests import (
    RequestDecision,
    decide_request_no_commit,
)
from app.services.calendar.requests_publication import (
    publish_approved_request,
    validate_request_source_for_approval,
    validate_request_target,
)
from app.services.calendar.requests_types import ConflictApprovalRequired
from app.services.calendar.writing import create_event_no_commit, update_event_no_commit
from test_calendar_occurrence_promotion import (
    OCCURRENCE_KEY,
    _create_occurrence_request,
    deterministic_request_clock,
)
from test_calendar_requests_integration import actor_for, approval_race_db


def _proposal(*, recurrence: bool = False) -> dict:
    return {
        "title": "Family swim",
        "time": {
            "all_day": False,
            "start": "2027-01-12T18:00",
            "end": "2027-01-12T19:30",
            "timezone": "Europe/Berlin",
        },
        "requested_scope": "selected",
        "suggested_member_ids": ["member-one"],
        "duration_minutes": 90,
        "public_description": "Approved public plan",
        "needs_ride": False,
        "recurrence": (
            {
                "frequency": "weekly",
                "interval": 1,
                "weekdays": ["TU"],
                "end": {"kind": "after_count", "count": 4},
            }
            if recurrence
            else None
        ),
        "private_fields_present": False,
    }


@pytest.mark.parametrize(
    ("target", "message"),
    [
        (
            {"original_occurrence_key": OCCURRENCE_KEY},
            "original occurrence key requires a recurrence scope",
        ),
        (
            {"recurrence_scope": "occurrence"},
            "recurrence scope requires an original occurrence key",
        ),
        (
            {"recurrence_scope": "following"},
            "recurrence scope requires an original occurrence key",
        ),
    ],
)
def test_request_schema_rejects_ambiguous_occurrence_targets(
    target: dict[str, str],
    message: str,
) -> None:
    with pytest.raises(ValidationError) as rejected:
        CreateCalendarRequest.model_validate(
            {
                "operation_id": "unsafe-target",
                "kind": "promote_event",
                "source_event_id": "source-event",
                "source_event_version": 1,
                "proposal": _proposal(),
                **target,
            }
        )
    assert message in str(rejected.value).lower()


def test_request_schema_allows_source_free_recurring_new_event_and_explicit_series() -> None:
    new_event = CreateCalendarRequest.model_validate(
        {
            "operation_id": "new-recurring-event",
            "kind": "new_event",
            "proposal": _proposal(recurrence=True),
        }
    )
    assert new_event.proposal.recurrence is not None

    series = CreateCalendarRequest.model_validate(
        {
            "operation_id": "explicit-series",
            "kind": "change_event",
            "source_event_id": "source-event",
            "source_event_version": 1,
            "original_occurrence_key": OCCURRENCE_KEY,
            "recurrence_scope": "series",
            "proposal": _proposal(recurrence=True),
        }
    )
    assert series.recurrence_scope == "series"


def _approve_with_token(
    session,
    *,
    request: CalendarRequest,
    operation_id: str,
    token: str | None,
):
    parent = session.get(User, 1)
    parent_member = session.scalar(
        select(CalendarMember).where(CalendarMember.user_id == parent.id)
    )

    def publish(data, source_id, source_version, conflict_token):
        validate_request_source_for_approval(
            session,
            parent,
            requester_user_id=request.requester_user_id,
            requester_member_id=request.requester_member_id,
            kind=request.kind,
            source_event_id=source_id,
            source_event_version=source_version,
        )
        return publish_approved_request(
            session,
            actor=parent,
            kind=request.kind,
            recurrence_scope=request.recurrence_scope,
            original_occurrence_key=request.original_occurrence_key,
            event_data=data,
            source_event_id=source_id,
            source_expected_version=source_version,
            conflict_token=conflict_token,
        )

    return decide_request_no_commit(
        session,
        actor=actor_for(parent, parent_member),
        request=request,
        expected_version=1,
        operation_id=operation_id,
        decision=RequestDecision(
            decision="approve",
            source_event_expected_version=1,
            conflict_acknowledgement_token=token,
        ),
        publish_event=publish,
        record_notice=lambda *_: None,
    )


def _blocking_event(session) -> CalendarEvent:
    parent = session.get(User, 1)
    parent_member = session.scalar(
        select(CalendarMember).where(CalendarMember.user_id == parent.id)
    )
    child = session.get(User, 3)
    child_member = session.scalar(
        select(CalendarMember).where(CalendarMember.child_id == child.child_id)
    )
    return create_event_no_commit(
        session,
        actor=parent,
        record_alerts=False,
        data=EventWrite.model_validate(
            {
                "title": "Existing blocking appointment",
                "scope": "selected",
                "time": {
                    "all_day": False,
                    "start": "2027-01-12T18:00",
                    "end": "2027-01-12T19:00",
                    "timezone": "Europe/Berlin",
                },
                "organizer_member_id": parent_member.id,
                "viewer_member_ids": [],
                "participants": [
                    {"member_id": child_member.id, "role": "required"}
                ],
                "guests": [],
                "description": None,
                "private_notes": None,
                "place": None,
                "directions_url": None,
                "meeting_url": None,
                "tags": [],
                "busy_mode": "busy",
                "recurrence": None,
                "transport_legs": [],
                "resource_reservations": [],
                "reminder_rules": [],
                "screen_publication": {"mode": "hidden"},
                "source_links": [],
            }
        ),
    )


@pytest.mark.parametrize(
    ("scope", "key"),
    [(None, OCCURRENCE_KEY), (None, None), ("occurrence", None)],
)
def test_stored_unsafe_target_rolls_back_without_releasing_private_root(
    approval_race_db,
    deterministic_request_clock,
    scope: str | None,
    key: str | None,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, sibling, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        request.recurrence_scope = scope
        request.original_occurrence_key = key
        session.commit()
        before_events = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises(CalendarError) as rejected:
            _approve_with_token(
                session,
                request=session.get(CalendarRequest, request_id),
                operation_id=f"unsafe-{scope}-{key}",
                token=None,
            )
        assert rejected.value.code == "validation_error"
        session.rollback()

        stored_request = session.get(CalendarRequest, request_id)
        stored_source = session.get(CalendarEvent, source_id)
        assert stored_request.state == "pending" and stored_request.version == 1
        assert stored_request.published_event_id is None
        assert stored_source.scope == "personal" and stored_source.version == 1
        assert stored_source.recurrence_json is not None
        assert session.scalar(select(func.count(CalendarEvent.id))) == before_events
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id
            )
        ) == 0
        with pytest.raises(CalendarError) as hidden:
            event_detail(
                source_id,
                original_occurrence_key=None,
                actor=sibling,
                session=session,
            )
        assert hidden.value.code == "not_found"


def test_explicit_series_with_representative_key_keeps_recurrence(
    approval_race_db,
    deterministic_request_clock,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        request.recurrence_scope = "series"
        proposal = deepcopy(request.proposal)
        proposal["recurrence"] = json.loads(source.recurrence_json)
        request.proposal = proposal
        session.commit()

        validate_request_target(
            source=session.get(CalendarEvent, source_id),
            recurrence_scope="series",
            original_occurrence_key=OCCURRENCE_KEY,
        )
        approved = _approve_with_token(
            session,
            request=session.get(CalendarRequest, request_id),
            operation_id="explicit-whole-series",
            token=None,
        )
        session.commit()

        stored = session.get(CalendarEvent, source_id)
        assert approved.published_event["id"] == source_id
        assert stored.scope == "selected"
        assert stored.recurrence_json is not None
        assert stored.version == 2
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id
            )
        ) == 0


def test_conflict_challenge_retry_publishes_one_detached_event_once(
    approval_race_db,
    deterministic_request_clock,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, sibling, source, request = _create_occurrence_request(session)
        blocker = _blocking_event(session)
        source_id, request_id, blocker_id = source.id, request.id, blocker.id
        session.commit()
        before_events = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises(ConflictApprovalRequired) as challenged:
            _approve_with_token(
                session,
                request=session.get(CalendarRequest, request_id),
                operation_id="blocked-promotion",
                token=None,
            )
        token = challenged.value.extra["conflict_token"]
        assert token.startswith("v1.")
        assert any(
            item["severity"] == "blocking"
            for item in challenged.value.extra["conflicts"]
        )
        session.rollback()

        assert session.get(CalendarRequest, request_id).state == "pending"
        assert session.get(CalendarRequest, request_id).version == 1
        assert session.get(CalendarEvent, source_id).version == 1
        assert session.get(CalendarEvent, source_id).scope == "personal"
        assert session.scalar(select(func.count(CalendarEvent.id))) == before_events
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id
            )
        ) == 0

        approved = _approve_with_token(
            session,
            request=session.get(CalendarRequest, request_id),
            operation_id="blocked-promotion",
            token=token,
        )
        published_id = approved.published_event["id"]
        session.commit()

        replay = _approve_with_token(
            session,
            request=session.get(CalendarRequest, request_id),
            operation_id="blocked-promotion",
            token=token,
        )
        assert replay.replayed is True
        assert replay.published_event["id"] == published_id
        assert session.scalar(select(func.count(CalendarEvent.id))) == before_events + 1
        assert published_id not in {source_id, blocker_id}
        assert session.get(CalendarEvent, source_id).scope == "personal"
        assert session.get(CalendarEvent, source_id).version == 2
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id,
                CalendarRecurrenceException.original_occurrence_key == OCCURRENCE_KEY,
                CalendarRecurrenceException.action == "cancel",
            )
        ) == 1
        with pytest.raises(CalendarError) as hidden:
            event_detail(
                source_id,
                original_occurrence_key=None,
                actor=sibling,
                session=session,
            )
        assert hidden.value.code == "not_found"


def test_changed_blocker_rejects_stale_challenge_without_partial_publication(
    approval_race_db,
    deterministic_request_clock,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        blocker = _blocking_event(session)
        source_id, request_id, blocker_id = source.id, request.id, blocker.id
        session.commit()

        with pytest.raises(ConflictApprovalRequired) as challenged:
            _approve_with_token(
                session,
                request=session.get(CalendarRequest, request_id),
                operation_id="stale-blocker-promotion",
                token=None,
            )
        token = challenged.value.extra["conflict_token"]
        session.rollback()
        blocker = session.get(CalendarEvent, blocker_id)
        update_event_no_commit(
            session,
            event=blocker,
            actor=session.get(User, 1),
            data=EventChanges(title="Changed blocking appointment"),
            expected_version=blocker.version,
            record_alerts=False,
        )
        session.commit()
        before_events = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises(CalendarError) as stale:
            _approve_with_token(
                session,
                request=session.get(CalendarRequest, request_id),
                operation_id="stale-blocker-promotion",
                token=token,
            )
        assert stale.value.code == "conflict_changed"
        session.rollback()

        stored_request = session.get(CalendarRequest, request_id)
        assert stored_request.state == "pending" and stored_request.version == 1
        assert stored_request.published_event_id is None
        assert session.get(CalendarEvent, source_id).version == 1
        assert session.scalar(select(func.count(CalendarEvent.id))) == before_events
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id
            )
        ) == 0


def _move_proposal(request: CalendarRequest, start: str, end: str) -> None:
    proposal = deepcopy(request.proposal)
    proposal["time"] = {
        "all_day": False,
        "start": start,
        "end": end,
        "timezone": "Europe/Berlin",
    }
    request.proposal = proposal
    request.proposal_start_at = datetime.fromisoformat(start).replace(
        tzinfo=ZoneInfo("Europe/Berlin")
    )


def test_unchanged_occurrence_time_does_not_conflict_with_suppressed_source(
    approval_race_db,
    deterministic_request_clock,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        _move_proposal(request, "2027-01-12T16:00", "2027-01-12T17:00")
        session.commit()

        approved = _approve_with_token(
            session,
            request=session.get(CalendarRequest, request_id),
            operation_id="same-time-promotion",
            token=None,
        )
        session.commit()

        published = session.get(CalendarEvent, approved.published_event["id"])
        assert published.start_local == "2027-01-12T16:00"
        assert session.get(CalendarEvent, source_id).version == 2
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id,
                CalendarRecurrenceException.original_occurrence_key == OCCURRENCE_KEY,
            )
        ) == 1


def test_move_to_different_series_date_still_conflicts_with_private_root(
    approval_race_db,
    deterministic_request_clock,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        _move_proposal(request, "2027-01-19T16:00", "2027-01-19T17:00")
        session.commit()

        with pytest.raises(ConflictApprovalRequired) as challenged:
            _approve_with_token(
                session,
                request=session.get(CalendarRequest, request_id),
                operation_id="different-date-promotion",
                token=None,
            )
        assert any(
            item["severity"] == "blocking"
            for item in challenged.value.extra["conflicts"]
        )
        session.rollback()

        assert session.get(CalendarRequest, request_id).state == "pending"
        assert session.get(CalendarEvent, source_id).version == 1
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id
            )
        ) == 0
