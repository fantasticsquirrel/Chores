from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime
import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarRecurrenceException,
)
from app.models.identity import User
from app.services.calendar.access import CalendarError, require_event_manage
from app.services.calendar.event_versions import claim_event_version
from app.services.calendar.alerts import record_event_change
from app.services.calendar.conflict_notices import record_conflict_notices
from app.services.calendar.event_write_support import (
    validated_links,
)
from app.services.calendar._restore_review import validate_restore_review
from app.services.calendar.recurrence_lifecycle import (
    canonical_occurrence_key,
    original_occurrence_date,
    split_recurrence_rules,
)
from app.services.calendar.scoped_trash_storage import (
    as_utc,
    detached_clone,
    mark_deleted,
)
from app.services.calendar.writing import stored_event_write


@dataclass(frozen=True)
class ScopedTrashRecord:
    event: CalendarEvent
    edit_scope: str
    original_occurrence_key: str | None
    parent: CalendarEvent | None
    marker: CalendarRecurrenceException | None


def delete_scoped_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    expected_version: int,
    edit_scope: str,
    original_occurrence_key: str | None,
) -> ScopedTrashRecord:
    require_event_manage(session, event=event, actor=identity)
    key = canonical_occurrence_key(event, original_occurrence_key)
    existing = session.scalar(
        select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == event.id,
            CalendarRecurrenceException.household_id == event.household_id,
            CalendarRecurrenceException.original_occurrence_key == key,
        )
    )
    if existing is not None and existing.action == "cancel" and not existing.override_event_id:
        from app.services.calendar.access import fail

        fail("not_found", "Event occurrence not found.", 404)
    now = claim_event_version(
        session, event=event, expected_version=expected_version, action="deleting"
    )
    if edit_scope == "occurrence":
        tombstone = None
        if existing is not None and existing.override_event_id:
            tombstone = session.scalar(
                select(CalendarEvent).where(
                    CalendarEvent.id == existing.override_event_id,
                    CalendarEvent.household_id == event.household_id,
                    CalendarEvent.deleted_at.is_(None),
                )
            )
            if tombstone is None:
                from app.services.calendar.access import fail

                fail("not_found", "Event occurrence not found.", 404)
            changed_at = claim_event_version(
                session,
                event=tombstone,
                expected_version=tombstone.version,
                action="deleting",
            )
            mark_deleted(tombstone, changed_at)
        else:
            tombstone = detached_clone(
                session,
                source=event,
                parent=event,
                occurrence_key=key,
                recurrence=None,
                now=now,
            )
        marker = existing or CalendarRecurrenceException(
            event_id=event.id,
            household_id=event.household_id,
            original_occurrence_key=key,
            action="cancel",
        )
        if existing is None:
            session.add(marker)
        marker.action = "cancel"
        marker.override_event_id = None
        tombstone_key = session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == tombstone.id,
                CalendarRecurrenceException.household_id == tombstone.household_id,
                CalendarRecurrenceException.original_occurrence_key == key,
            )
        )
        if tombstone_key is None:
            session.add(
                CalendarRecurrenceException(
                    event_id=tombstone.id,
                    household_id=tombstone.household_id,
                    original_occurrence_key=key,
                    action="cancel",
                )
            )
        session.flush()
        record_event_change(
            session,
            household_id=event.household_id,
            actor=identity,
            event=event,
            change={
                "kind": "deleted",
                "original_occurrence_key": key,
                "affected_dates": (original_occurrence_date(key).isoformat(),),
            },
        )
        return ScopedTrashRecord(tombstone, edit_scope, key, event, marker)
    if edit_scope != "following":
        from app.services.calendar.access import fail

        fail("validation_error", "Unsupported recurrence deletion scope.", 422)
    root_rule, successor_rule = split_recurrence_rules(
        event, original_occurrence_key=key
    )
    successor = detached_clone(
        session,
        source=event,
        parent=event,
        occurrence_key=key,
        recurrence=successor_rule,
        now=now,
    )
    event.recurrence_json = json.dumps(root_rule, separators=(",", ":"))
    selected_date = original_occurrence_date(key)
    for exception in list(
        session.scalars(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event.id,
                CalendarRecurrenceException.household_id == event.household_id,
            )
        )
    ):
        if original_occurrence_date(exception.original_occurrence_key) >= selected_date:
            exception.event_id = successor.id
    for response in list(
        session.scalars(
            select(CalendarEventOccurrenceResponse).where(
                CalendarEventOccurrenceResponse.event_id == event.id,
                CalendarEventOccurrenceResponse.household_id == event.household_id,
            )
        )
    ):
        if original_occurrence_date(response.original_occurrence_key) >= selected_date:
            response.event_id = successor.id
    session.flush()
    marker = CalendarRecurrenceException(
        event_id=event.id,
        household_id=event.household_id,
        original_occurrence_key=key,
        action="cancel",
    )
    session.add(marker)
    session.flush()
    record_event_change(
        session,
        household_id=event.household_id,
        actor=identity,
        event=event,
        change={
            "kind": "deleted",
            "original_occurrence_key": key,
            "affected_dates": (selected_date.isoformat(),),
        },
    )
    return ScopedTrashRecord(successor, edit_scope, key, event, marker)


def scoped_record_for_event(
    session: Session, *, event: CalendarEvent
) -> ScopedTrashRecord:
    if event.series_parent_id is None:
        return ScopedTrashRecord(event, "series", None, None, None)
    parent = session.scalar(
        select(CalendarEvent).where(
            CalendarEvent.id == event.series_parent_id,
            CalendarEvent.household_id == event.household_id,
        )
    )
    if parent is None:
        from app.services.calendar.access import fail

        fail("not_found", "Event not found.", 404)
    if event.recurrence_json is None:
        tombstone_key = session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event.id,
                CalendarRecurrenceException.household_id == event.household_id,
                CalendarRecurrenceException.action == "cancel",
                CalendarRecurrenceException.override_event_id.is_(None),
            )
        )
        if tombstone_key is None:
            return ScopedTrashRecord(event, "series", None, None, None)
        key = tombstone_key.original_occurrence_key
    else:
        start_date = (
            date.fromisoformat(event.start_local)
            if event.all_day
            else datetime.fromisoformat(event.start_local).date()
        )
        candidates = list(
            session.scalars(
                select(CalendarRecurrenceException).where(
                    CalendarRecurrenceException.event_id == parent.id,
                    CalendarRecurrenceException.household_id == parent.household_id,
                    CalendarRecurrenceException.action == "cancel",
                    CalendarRecurrenceException.override_event_id.is_(None),
                )
            )
        )
        matching = [
            row
            for row in candidates
            if original_occurrence_date(row.original_occurrence_key) == start_date
        ]
        if len(matching) != 1:
            return ScopedTrashRecord(event, "series", None, None, None)
        key = matching[0].original_occurrence_key
    marker = session.scalar(
        select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == parent.id,
            CalendarRecurrenceException.household_id == parent.household_id,
            CalendarRecurrenceException.original_occurrence_key == key,
            CalendarRecurrenceException.action == "cancel",
            CalendarRecurrenceException.override_event_id.is_(None),
        )
    )
    if marker is None:
        return ScopedTrashRecord(event, "series", None, None, None)
    scope = "following" if event.recurrence_json is not None else "occurrence"
    return ScopedTrashRecord(event, scope, key, parent, marker)


def validate_restore_source_access(
    session: Session, *, event: CalendarEvent, identity: User
) -> None:
    write = stored_event_write(session, event)
    links: list[dict] = [
        item.model_dump(mode="json") for item in write.source_links
    ]
    if write.school_link is not None:
        links.append({"kind": "school", **write.school_link.model_dump(mode="json")})
    try:
        validated_links(
            session,
            household_id=event.household_id,
            identity=identity,
            links=links,
            event=event,
            attendee_member_ids={item.member_id for item in write.participants},
        )
    except CalendarError as exc:
        if exc.status_code == 403:
            raise
        from app.services.calendar.access import fail

        fail("not_found", "Event not found.", 404)


def restore_record_no_commit(
    session: Session,
    *,
    record: ScopedTrashRecord,
    identity: User,
    expected_version: int,
    edit_scope: str,
    original_occurrence_key: str | None,
    conflict_acknowledgement_token: str | None,
) -> CalendarEvent:
    event = record.event
    recoverable_until = (
        as_utc(event.recoverable_until) if event.recoverable_until else None
    )
    if event.deleted_at is None or recoverable_until is None or recoverable_until <= datetime.now(UTC):
        from app.services.calendar.access import fail

        fail("not_found", "Event not found.", 404)
    require_event_manage(session, event=event, actor=identity)
    if record.edit_scope != edit_scope or record.original_occurrence_key != original_occurrence_key:
        from app.services.calendar.access import fail

        fail("validation_error", "Restore scope does not match the trash item.", 422)
    if record.parent is not None:
        if record.parent.deleted_at is not None:
            from app.services.calendar.access import fail

            fail("not_found", "Event not found.", 404)
        require_event_manage(session, event=record.parent, actor=identity)
        canonical_occurrence_key(
            event if edit_scope == "following" else record.parent,
            original_occurrence_key,
        )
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
    affected_date = (
        original_occurrence_date(record.original_occurrence_key).isoformat()
        if record.original_occurrence_key
        else (
            date.fromisoformat(event.start_local).isoformat()
            if event.all_day
            else datetime.fromisoformat(event.start_local).date().isoformat()
        )
    )
    event.deleted_at = None
    event.recoverable_until = None
    event.updated_at = now
    if record.parent is not None:
        claim_event_version(
            session,
            event=record.parent,
            expected_version=record.parent.version,
            action="restoring",
        )
        if edit_scope == "occurrence":
            assert record.marker is not None
            record.marker.action = "override"
            record.marker.override_event_id = event.id
            tombstone_key = session.scalar(
                select(CalendarRecurrenceException).where(
                    CalendarRecurrenceException.event_id == event.id,
                    CalendarRecurrenceException.household_id == event.household_id,
                    CalendarRecurrenceException.original_occurrence_key
                    == record.original_occurrence_key,
                    CalendarRecurrenceException.action == "cancel",
                    CalendarRecurrenceException.override_event_id.is_(None),
                )
            )
            if tombstone_key is not None:
                session.delete(tombstone_key)
        else:
            assert record.marker is not None
            session.delete(record.marker)
    session.flush()
    # A following-scope delete splits the selected tail into its own recurring
    # event.  Restore review already validates that successor across the full
    # recurrence horizon, so alerts and immediate conflict discovery must keep
    # using the successor's root identity.  Occurrence restores remain
    # overrides of the original parent occurrence.
    alert_event = (
        event if edit_scope == "following" else record.parent or event
    )
    record_event_change(
        session,
        household_id=event.household_id,
        actor=identity,
        event=alert_event,
        change={
            "kind": "restored",
            "original_occurrence_key": record.original_occurrence_key,
            "affected_dates": (affected_date,),
        },
    )
    record_conflict_notices(
        session,
        actor=identity,
        root_event=alert_event,
        effective_event=event,
        affected_member_ids=affected_member_ids,
        original_occurrence_key=(
            None
            if edit_scope == "following"
            else record.original_occurrence_key
        ),
        generic_change_kind="restored",
    )
    return event


__all__ = [
    "ScopedTrashRecord",
    "delete_scoped_no_commit",
    "restore_record_no_commit",
    "scoped_record_for_event",
    "validate_restore_source_access",
]
