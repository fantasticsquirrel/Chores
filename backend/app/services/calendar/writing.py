"""Public Calendar write lifecycle interfaces."""

from __future__ import annotations

from typing import Any, Mapping

from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.identity import User
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.conflict_notices import record_conflict_notices
from app.services.calendar.event_actions import (
    delete_event_no_commit,
    restore_event_no_commit,
    set_rsvp_no_commit,
)
from app.services.calendar.event_persistence import (
    create_event_no_commit as _create_event_no_commit,
    stored_event_write,
    update_event_no_commit as _update_event_no_commit,
)
from app.services.calendar.event_write_support import validated_conflict_member_ids
from app.services.calendar.mutation_receipts import (
    IdempotencyClaim,
    canonical_request_hash,
    claim_idempotency_key,
    finish_idempotency_key,
)


def record_validated_conflict_notices(
    session: Session,
    *,
    actor: User,
    event: CalendarEvent,
    conflict_acknowledgement_token: str | None,
    creating: bool,
    root_event: CalendarEvent | None = None,
    original_occurrence_key: str | None = None,
    generic_change_kind: str | None = None,
) -> int:
    affected = validated_conflict_member_ids(
        session,
        actor=actor,
        event=event,
        token=conflict_acknowledgement_token,
        creating=creating,
    )
    return record_conflict_notices(
        session,
        actor=actor,
        root_event=root_event or event,
        effective_event=event,
        affected_member_ids=affected,
        original_occurrence_key=original_occurrence_key,
        generic_change_kind=generic_change_kind,
    )


def create_event_no_commit(
    session: Session,
    *,
    household_id: int | None = None,
    identity: User | None = None,
    actor: User | None = None,
    data: EventWrite | Mapping[str, Any],
    idempotency_key: str | None = None,
    conflict_acknowledgement_token: str | None = None,
    record_alerts: bool = True,
) -> CalendarEvent:
    resolved_actor = actor or identity
    event = _create_event_no_commit(
        session,
        household_id=household_id,
        identity=identity,
        actor=actor,
        data=data,
        idempotency_key=idempotency_key,
        conflict_acknowledgement_token=conflict_acknowledgement_token,
        record_alerts=record_alerts,
    )
    if record_alerts and resolved_actor is not None:
        record_validated_conflict_notices(
            session,
            actor=resolved_actor,
            event=event,
            conflict_acknowledgement_token=conflict_acknowledgement_token,
            creating=True,
        )
    return event


def update_event_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User | None = None,
    actor: User | None = None,
    data: EventChanges | Mapping[str, Any],
    expected_version: int,
    idempotency_key: str | None = None,
    conflict_acknowledgement_token: str | None = None,
    record_alerts: bool = True,
) -> CalendarEvent:
    resolved_actor = actor or identity
    updated = _update_event_no_commit(
        session,
        event=event,
        identity=identity,
        actor=actor,
        data=data,
        expected_version=expected_version,
        idempotency_key=idempotency_key,
        conflict_acknowledgement_token=conflict_acknowledgement_token,
        record_alerts=record_alerts,
    )
    if record_alerts and resolved_actor is not None:
        record_validated_conflict_notices(
            session,
            actor=resolved_actor,
            event=updated,
            conflict_acknowledgement_token=conflict_acknowledgement_token,
            creating=False,
            generic_change_kind="updated",
        )
    return updated


__all__ = [
    "IdempotencyClaim",
    "canonical_request_hash",
    "claim_idempotency_key",
    "create_event_no_commit",
    "delete_event_no_commit",
    "finish_idempotency_key",
    "record_validated_conflict_notices",
    "restore_event_no_commit",
    "set_rsvp_no_commit",
    "stored_event_write",
    "update_event_no_commit",
]
