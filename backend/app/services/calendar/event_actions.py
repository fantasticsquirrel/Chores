from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from typing import Any, Mapping

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent, CalendarEventOccurrenceResponse, CalendarEventParticipant,
)
from app.models.identity import User
from app.services.calendar.access import actor_member, calendar_module_access, fail, require_event_manage, resolve_person
from app.services.calendar.alerts import record_event_change, record_rsvp_change
from app.services.calendar.conflict_notices import record_conflict_notices
from app.services.calendar.event_versions import claim_event_version
from app.services.calendar._restore_review import validate_restore_review


def delete_event_no_commit(session: Session, *, event: CalendarEvent, identity: User, expected_version: int) -> CalendarEvent:
    require_event_manage(session, event=event, actor=identity)
    now = claim_event_version(
        session,
        event=event,
        expected_version=expected_version,
        action="deleting",
    )
    event.status = "deleted"
    event.deleted_at = now
    event.recoverable_until = now + timedelta(days=30)
    event.updated_at = now
    session.flush()
    record_event_change(
        session,
        household_id=event.household_id,
        actor=identity,
        event=event,
        change={"kind": "deleted", "affected_dates": (event.start_utc.date().isoformat(),)},
    )
    return event


def restore_event_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    expected_version: int,
    conflict_acknowledgement_token: str | None = None,
) -> CalendarEvent:
    require_event_manage(session, event=event, actor=identity)
    recoverable_until = event.recoverable_until
    if recoverable_until is not None:
        recoverable_until = (
            recoverable_until.replace(tzinfo=UTC)
            if recoverable_until.tzinfo is None
            else recoverable_until.astimezone(UTC)
        )
    now = datetime.now(UTC)
    if event.deleted_at is None or recoverable_until is None or recoverable_until <= now:
        fail("not_found", "Event not found.", 404)
    from app.services.calendar.scoped_trash import validate_restore_source_access

    validate_restore_source_access(session, event=event, identity=identity)
    affected_member_ids = validate_restore_review(
        session,
        event=event,
        actor=identity,
        expected_version=expected_version,
        conflict_acknowledgement_token=conflict_acknowledgement_token,
    )
    now = claim_event_version(
        session,
        event=event,
        expected_version=expected_version,
        action="restoring",
    )
    event.status = "confirmed"
    event.deleted_at = None
    event.recoverable_until = None
    event.updated_at = now
    session.flush()
    record_event_change(
        session,
        household_id=event.household_id,
        actor=identity,
        event=event,
        change={"kind": "restored", "affected_dates": (event.start_utc.date().isoformat(),)},
    )
    record_conflict_notices(
        session,
        actor=identity,
        root_event=event,
        affected_member_ids=affected_member_ids,
        generic_change_kind="restored",
    )
    return event


def set_rsvp_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    response: str,
    private_comment: str | None = None,
    proposed_time: Mapping[str, Any] | None = None,
    expected_version: int | None = None,
    original_occurrence_key: str | None = None,
    person_id: str | None = None,
    idempotency_key: str | None = None,
) -> CalendarEventParticipant:
    del idempotency_key
    if not calendar_module_access(session, identity)[1]:
        fail("forbidden", "Calendar management access is required.", 403)
    access = require_event_manage(session, event=event, actor=identity) if person_id else None
    mine = actor_member(session, identity)
    target = resolve_person(session, identity, person_id=person_id) if person_id else mine
    if access is None:
        from app.services.calendar.access import require_event_view

        require_event_view(session, event=event, actor=identity)
    if expected_version is not None:
        changed_at = claim_event_version(
            session,
            event=event,
            expected_version=expected_version,
            action="responding",
        )
    else:
        changed_at = datetime.now(UTC)
    participant = session.get(
        CalendarEventParticipant,
        {"event_id": event.id, "member_id": target.id, "household_id": event.household_id},
    )
    if participant is None:
        fail("forbidden", "Only an event participant may respond.", 403)
    now = changed_at
    if original_occurrence_key is not None:
        from app.services.calendar.read import find_event_occurrence

        find_event_occurrence(
            session,
            event=event,
            original_occurrence_key=original_occurrence_key,
        )
        occurrence_response = session.get(
            CalendarEventOccurrenceResponse,
            {
                "event_id": event.id,
                "member_id": target.id,
                "household_id": event.household_id,
                "original_occurrence_key": original_occurrence_key,
            },
        )
        previous_response = (
            occurrence_response.response if occurrence_response else participant.response
        )
        if occurrence_response is None:
            occurrence_response = CalendarEventOccurrenceResponse(
                event_id=event.id,
                member_id=target.id,
                household_id=event.household_id,
                original_occurrence_key=original_occurrence_key,
                response=response,
                responded_at=now,
            )
            session.add(occurrence_response)
        occurrence_response.response = response
        occurrence_response.response_comment = private_comment
        occurrence_response.proposed_time_json = (
            json.dumps(proposed_time, separators=(",", ":"))
            if proposed_time
            else None
        )
        occurrence_response.responded_at = now
        occurrence_response.updated_at = now
    else:
        previous_response = participant.response
        participant.response = response
        participant.response_comment = private_comment
        participant.proposed_time_json = json.dumps(proposed_time, separators=(",", ":")) if proposed_time else None
        participant.responded_at = now
        participant.updated_at = now
    event.updated_at = now
    session.flush()
    record_rsvp_change(
        session,
        household_id=event.household_id,
        actor=identity,
        event=event,
        participant=participant,
        previous_response=previous_response,
    )
    return participant



__all__ = ["delete_event_no_commit", "restore_event_no_commit", "set_rsvp_no_commit"]
