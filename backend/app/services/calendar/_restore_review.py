from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarEventResource,
)
from app.models.identity import User
from app.services.calendar.access import fail
from app.services.calendar.event_write_support import validate_conflict_token


def validate_restore_review(
    session: Session,
    *,
    event: CalendarEvent,
    actor: User,
    expected_version: int,
    conflict_acknowledgement_token: str | None,
) -> tuple[str, ...]:
    """Validate the current tombstone before a restore mutates durable state."""

    if event.version != expected_version:
        fail(
            "stale_version",
            "Event changed; reload before restoring.",
            409,
            current_version=event.version,
        )
    participants = list(
        session.scalars(
            select(CalendarEventParticipant).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
            )
        )
    )
    resources = list(
        session.scalars(
            select(CalendarEventResource).where(
                CalendarEventResource.event_id == event.id,
                CalendarEventResource.household_id == event.household_id,
            )
        )
    )
    checked = validate_conflict_token(
        session,
        actor=actor,
        event=event,
        participants=participants,
        resources=resources,
        token=conflict_acknowledgement_token,
        issue_conflict_token_on_missing=True,
    )
    if checked is None:
        return ()
    return tuple(
        sorted(
            {
                item.subject_id
                for item in checked.result.conflicts
                if item.subject_id is not None
                and item.subject_kind == "member"
                and item.severity.value == "blocking"
            }
        )
    )


__all__ = ["validate_restore_review"]
