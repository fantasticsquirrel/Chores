"""Owner-validated publication of one child personal-series occurrence."""

from __future__ import annotations

from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.schemas.calendar import EventWrite
from app.services.calendar.access import fail, require_event_manage
from app.services.calendar.alerts import record_event_change
from app.services.calendar.event_versions import claim_event_version
from app.services.calendar.recurrence_lifecycle import canonical_occurrence_key
from app.services.calendar.writing import create_event_no_commit, stored_event_write


def promote_personal_occurrence_no_commit(
    session: Session,
    *,
    source: CalendarEvent,
    actor: User,
    approved_write: EventWrite,
    expected_version: int,
    original_occurrence_key: str | None,
    conflict_acknowledgement_token: str | None,
    review_conflicts: Callable[[EventWrite], None],
) -> CalendarEvent:
    """Detach one public event while the private series remains private."""
    if actor.role not in {UserRole.PARENT, UserRole.PARENT_ADMIN}:
        fail("forbidden", "Only a parent can approve this promotion.", 403)
    require_event_manage(session, event=source, actor=actor)
    creator = session.get(CalendarMember, source.created_by_member_id)
    child = (
        session.get(Child, creator.child_id)
        if creator is not None and creator.kind == "child" and creator.child_id
        else None
    )
    active_creator = (
        session.scalar(
            select(User.id).where(
                User.household_id == source.household_id,
                User.child_id == child.id,
                User.active.is_(True),
            )
        )
        if child is not None and child.active and child.household_id == source.household_id
        else None
    )
    if (
        source.scope != "personal"
        or source.recurrence_json is None
        or source.status not in {"confirmed", "tentative"}
        or creator is None
        or creator.household_id != source.household_id
        or active_creator is None
    ):
        fail("not_found", "Event occurrence not found.", 404)
    approved_data = approved_write.model_dump(mode="json")
    if approved_write.organizer_member_id is None:
        approved_data["organizer_member_id"] = source.organizer_member_id
        approved_write = EventWrite.model_validate(approved_data)
    elif approved_write.organizer_member_id != source.organizer_member_id:
        fail("forbidden", "A supervised personal event cannot be reassigned.", 403)
    if approved_write.scope not in {"family", "selected"}:
        fail("validation_error", "A promoted occurrence must be shared.", 422)
    audience_ids = set(approved_write.viewer_member_ids)
    audience_ids.update(item.member_id for item in approved_write.participants)
    if creator.id not in audience_ids:
        fail("validation_error", "The requester must remain included.", 422)

    occurrence_key = canonical_occurrence_key(source, original_occurrence_key)
    existing = session.scalar(
        select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == source.id,
            CalendarRecurrenceException.household_id == source.household_id,
            CalendarRecurrenceException.original_occurrence_key == occurrence_key,
        )
    )
    if existing is not None:
        fail(
            "stale_version",
            "Event occurrence changed before it could be promoted.",
            409,
            current_version=source.version,
        )

    private_source = stored_event_write(session, source)
    detached_data = approved_write.model_dump(mode="json")
    detached_data.update(
        {
            "recurrence": None,
            "private_notes": private_source.private_notes,
            "directions_url": private_source.directions_url,
            "meeting_url": private_source.meeting_url,
            "reminder_rules": [
                item.model_dump(mode="json", exclude_none=True)
                for item in private_source.reminder_rules
            ],
        }
    )
    detached_write = EventWrite.model_validate(detached_data)

    claim_event_version(
        session,
        event=source,
        expected_version=expected_version,
        action="promoting this occurrence",
    )
    session.add(
        CalendarRecurrenceException(
            event_id=source.id,
            household_id=source.household_id,
            original_occurrence_key=occurrence_key,
            action="cancel",
        )
    )
    session.flush()
    review_conflicts(detached_write)
    detached = create_event_no_commit(
        session,
        actor=actor,
        data=detached_write,
        conflict_acknowledgement_token=conflict_acknowledgement_token,
        record_alerts=False,
    )
    detached.created_by_member_id = source.created_by_member_id
    session.flush()
    record_event_change(
        session,
        household_id=source.household_id,
        actor=actor,
        event=source,
        change={
            "kind": "occurrence_promoted",
            "original_occurrence_key": occurrence_key,
            "affected_dates": (occurrence_key[:10],),
        },
    )
    record_event_change(
        session,
        household_id=detached.household_id,
        actor=actor,
        event=detached,
        change={"kind": "created", "affected_dates": (detached.start_utc.date().isoformat(),)},
    )
    return detached


__all__ = ["promote_personal_occurrence_no_commit"]
