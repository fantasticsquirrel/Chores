from __future__ import annotations

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.api.calendar_api_support import (
    affected_dates, claim_operation, complete_operation, event_mutation,
    replay_event_operation,
)
from app.api.dependencies import get_db_session, require_module_manage
from app.models.enums import UserRole
from app.models.identity import User
from app.modules import MODULE_CALENDAR
from app.schemas.calendar import (
    CreateEventRequest, DuplicateEventRequest, EventMutationRequest,
    RecurrenceImpactRequest, RsvpRequest, UpdateEventRequest,
)
from app.schemas.calendar_trash import CalendarTrashPage
from app.services.calendar.events import cancel_event_no_commit, duplicate_event_no_commit, recurrence_impact, update_with_scope_no_commit
from app.services.calendar.read import get_event_for_household
from app.services.calendar.recurrence_lifecycle import canonical_single_occurrence_key
from app.services.calendar.scoped_trash import (
    delete_scoped_no_commit,
    restore_record_no_commit,
    scoped_record_for_event,
)
from app.services.calendar.scoped_trash_listing import trash_page
from app.services.calendar.writing import create_event_no_commit, delete_event_no_commit, restore_event_no_commit, set_rsvp_no_commit


router = APIRouter()
_manage = require_module_manage(
    MODULE_CALENDAR, UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD
)
_trash_manage = require_module_manage(
    MODULE_CALENDAR, UserRole.PARENT_ADMIN, UserRole.PARENT
)


@router.post("/events", status_code=status.HTTP_201_CREATED)
def create_event(
    payload: CreateEventRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    claim = claim_operation(session, actor, "event.create", payload.operation_id, payload)
    if claim.replayed:
        return replay_event_operation(session, actor, claim)
    event = create_event_no_commit(
        session,
        identity=actor,
        data=payload.event,
        conflict_acknowledgement_token=payload.conflict_acknowledgement_token,
    )
    body = event_mutation(event, actor, session, payload.operation_id)
    return complete_operation(session, claim, body, 201)


@router.patch("/events/{event_id}")
def update_event(
    event_id: str,
    payload: UpdateEventRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    claim = claim_operation(
        session,
        actor,
        "event.update",
        payload.operation_id,
        payload,
        resource_id=event_id,
    )
    if claim.replayed:
        return replay_event_operation(
            session, actor, claim, addressed_event_id=event_id
        )
    event = get_event_for_household(session, household_id=actor.household_id, event_id=event_id)
    result = update_with_scope_no_commit(
        session,
        event=event,
        identity=actor,
        changes=payload.changes,
        expected_version=payload.expected_version,
        edit_scope=payload.edit_scope,
        original_occurrence_key=payload.original_occurrence_key,
        conflict_acknowledgement_token=payload.conflict_acknowledgement_token,
    )
    body = event_mutation(result, actor, session, payload.operation_id)
    return complete_operation(session, claim, body)

@router.post("/events/{event_id}/recurrence-impact")
def event_recurrence_impact(
    event_id: str,
    payload: RecurrenceImpactRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    event = get_event_for_household(
        session, household_id=actor.household_id, event_id=event_id
    )
    return recurrence_impact(
        session,
        event=event,
        identity=actor,
        expected_version=payload.expected_version,
        edit_scope=payload.edit_scope,
        original_occurrence_key=payload.original_occurrence_key,
        changes=payload.changes,
    )


@router.delete("/events/{event_id}")
def delete_event(
    event_id: str,
    payload: EventMutationRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    claim = claim_operation(
        session, actor, "event.delete", payload.operation_id, payload, resource_id=event_id
    )
    if claim.replayed:
        return replay_event_operation(
            session, actor, claim, addressed_event_id=event_id
        )
    event = get_event_for_household(session, household_id=actor.household_id, event_id=event_id)
    requested_scope = payload.edit_scope
    single_key = None
    if event.recurrence_json is None:
        if requested_scope == "following":
            from app.services.calendar.access import fail

            fail("validation_error", "A single event does not have following occurrences.", 422)
        if requested_scope == "occurrence":
            single_key = canonical_single_occurrence_key(
                event, payload.original_occurrence_key
            )
    if event.recurrence_json is not None and requested_scope in {
        "occurrence",
        "following",
    }:
        record = delete_scoped_no_commit(
            session,
            event=event,
            identity=actor,
            expected_version=payload.expected_version,
            edit_scope=requested_scope,
            original_occurrence_key=payload.original_occurrence_key,
        )
        deleted = record.event
        scope = record.edit_scope
        occurrence_key = record.original_occurrence_key
    else:
        deleted = delete_event_no_commit(
            session,
            event=event,
            identity=actor,
            expected_version=payload.expected_version,
        )
        scope = "occurrence" if single_key else "series"
        occurrence_key = single_key
    body = {
        "result": {
            "event_id": deleted.id,
            "version": deleted.version,
            "edit_scope": scope,
            "original_occurrence_key": occurrence_key,
            "deleted_at": deleted.deleted_at.isoformat().replace("+00:00", "Z"),
            "recoverable_until": deleted.recoverable_until.isoformat().replace("+00:00", "Z"),
        },
        "operation_id": payload.operation_id,
        "replayed": False,
        "affected_dates": (
            [occurrence_key[:10]] if occurrence_key else affected_dates(deleted)
        ),
    }
    return complete_operation(session, claim, body)


@router.get("/trash", response_model=CalendarTrashPage)
def get_trash(
    cursor: str | None = Query(default=None, max_length=1000),
    limit: int = Query(default=50, ge=1, le=100),
    actor: User = Depends(_trash_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    return trash_page(
        session, identity=actor, cursor=cursor, limit=limit
    )


@router.post("/events/{event_id}/cancel")
def cancel_event(
    event_id: str,
    payload: EventMutationRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    claim = claim_operation(
        session, actor, "event.cancel", payload.operation_id, payload, resource_id=event_id
    )
    if claim.replayed:
        return replay_event_operation(
            session, actor, claim, addressed_event_id=event_id
        )
    event = get_event_for_household(session, household_id=actor.household_id, event_id=event_id)
    result = cancel_event_no_commit(session, event=event, identity=actor, expected_version=payload.expected_version, edit_scope=payload.edit_scope, original_occurrence_key=payload.original_occurrence_key)
    body = event_mutation(result, actor, session, payload.operation_id)
    return complete_operation(session, claim, body)


@router.post("/events/{event_id}/restore")
def restore_event(
    event_id: str,
    payload: EventMutationRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    claim = claim_operation(
        session, actor, "event.restore", payload.operation_id, payload, resource_id=event_id
    )
    if claim.replayed:
        return replay_event_operation(
            session, actor, claim, addressed_event_id=event_id
        )
    event = get_event_for_household(session, household_id=actor.household_id, event_id=event_id, include_deleted=True)
    record = scoped_record_for_event(session, event=event)
    if record.edit_scope == "series":
        single_restore = event.recurrence_json is None and payload.edit_scope == "occurrence"
        if single_restore:
            canonical_single_occurrence_key(event, payload.original_occurrence_key)
        elif payload.edit_scope != "series" or payload.original_occurrence_key is not None:
            from app.services.calendar.access import fail

            fail("validation_error", "Restore scope does not match the trash item.", 422)
        result = restore_event_no_commit(
            session,
            event=event,
            identity=actor,
            expected_version=payload.expected_version,
            conflict_acknowledgement_token=payload.conflict_acknowledgement_token,
        )
    else:
        result = restore_record_no_commit(
            session,
            record=record,
            identity=actor,
            expected_version=payload.expected_version,
            edit_scope=payload.edit_scope,
            original_occurrence_key=payload.original_occurrence_key,
            conflict_acknowledgement_token=payload.conflict_acknowledgement_token,
        )
    body = event_mutation(result, actor, session, payload.operation_id)
    body["result"].update(
        {
            "event_id": result.id,
            "version": result.version,
            "edit_scope": (
                payload.edit_scope
                if record.edit_scope == "series" and event.recurrence_json is None
                else record.edit_scope
            ),
            "original_occurrence_key": (
                payload.original_occurrence_key
                if record.edit_scope == "series" and event.recurrence_json is None
                else record.original_occurrence_key
            ),
        }
    )
    return complete_operation(session, claim, body)


@router.post("/events/{event_id}/duplicate", status_code=status.HTTP_201_CREATED)
def duplicate_event(
    event_id: str,
    payload: DuplicateEventRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    claim = claim_operation(
        session,
        actor,
        "event.duplicate",
        payload.operation_id,
        payload,
        resource_id=event_id,
    )
    if claim.replayed:
        return replay_event_operation(
            session, actor, claim, addressed_event_id=event_id
        )
    event = get_event_for_household(session, household_id=actor.household_id, event_id=event_id)
    duplicate = duplicate_event_no_commit(
        session,
        event=event,
        identity=actor,
        expected_version=payload.expected_version,
        original_occurrence_key=payload.original_occurrence_key,
        title=payload.title,
        time=payload.time.model_dump(mode="json") if payload.time else None,
    )
    body = event_mutation(duplicate, actor, session, payload.operation_id)
    return complete_operation(session, claim, body, 201)


@router.post("/events/{event_id}/rsvp")
def rsvp(
    event_id: str,
    payload: RsvpRequest,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    claim = claim_operation(
        session, actor, "event.rsvp", payload.operation_id, payload, resource_id=event_id
    )
    if claim.replayed:
        return replay_event_operation(
            session,
            actor,
            claim,
            manage=False,
            addressed_event_id=event_id,
        )
    event = get_event_for_household(session, household_id=actor.household_id, event_id=event_id)
    set_rsvp_no_commit(
        session,
        event=event,
        identity=actor,
        response=payload.response,
        private_comment=payload.comment,
        proposed_time=payload.proposed_time.model_dump(mode="json") if payload.proposed_time else None,
        expected_version=payload.expected_version,
        original_occurrence_key=payload.original_occurrence_key,
    )
    body = event_mutation(
        event,
        actor,
        session,
        payload.operation_id,
        original_occurrence_key=payload.original_occurrence_key,
    )
    return complete_operation(session, claim, body)



__all__ = ["router"]
