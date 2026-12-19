from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import json
from typing import Any, Mapping
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventSourceLink,
    CalendarRecurrenceException,
)
from app.models.identity import User
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.access import fail, require_event_manage
from app.services.calendar.alerts import record_event_change
from app.services.calendar.read import fetch_household_occurrences
from app.services.calendar.event_versions import claim_event_version
from app.services.calendar.event_persistence import (
    authorize_event_clone,
    create_event_clone_no_commit,
)
from app.services.calendar.recurrence_lifecycle import (
    canonical_occurrence_key,
    original_occurrence_date,
    parse_original_occurrence,
    split_recurrence_rules,
)
from app.services.calendar.writing import (
    record_validated_conflict_notices,
    stored_event_write,
    create_event_no_commit,
    update_event_no_commit,
)
from app.services.calendar.supervised_personal import require_creator_patch


def preserve_clone_protected_fields(
    session: Session,
    *,
    source: CalendarEvent,
    clone: CalendarEvent,
) -> None:
    clone.created_by_member_id = source.created_by_member_id
    clone.school_link_json = source.school_link_json
    for row in session.scalars(
        select(CalendarEventSourceLink).where(
            CalendarEventSourceLink.event_id == source.id,
            CalendarEventSourceLink.household_id == source.household_id,
        )
    ):
        session.add(
            CalendarEventSourceLink(
                event_id=clone.id,
                household_id=clone.household_id,
                kind=row.kind,
                source_id=row.source_id,
                safe_label=row.safe_label,
                source_revision=row.source_revision,
            )
        )


def update_with_scope_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    changes: EventChanges | Mapping[str, Any],
    expected_version: int,
    edit_scope: str,
    original_occurrence_key: str | None = None,
    conflict_acknowledgement_token: str | None = None,
) -> CalendarEvent:
    if edit_scope == "series" or event.recurrence_json is None:
        return update_event_no_commit(
            session,
            event=event,
            identity=identity,
            data=changes,
            expected_version=expected_version,
            conflict_acknowledgement_token=conflict_acknowledgement_token,
        )
    require_event_manage(session, event=event, actor=identity)
    patch = changes if isinstance(changes, EventChanges) else EventChanges.model_validate(changes)
    require_creator_patch(session, actor=identity, event=event, changes=patch)
    original_occurrence_key = canonical_occurrence_key(event, original_occurrence_key)
    original_date = parse_original_occurrence(event, original_occurrence_key).date()
    current = stored_event_write(session, event).model_dump(mode="json")
    # A detached occurrence/future successor starts at the selected original
    # key, not at the root series' first date. Preserve the stored duration
    # unless the caller explicitly changes the time.
    if event.all_day:
        days = max(1, (date.fromisoformat(event.end_local) - date.fromisoformat(event.start_local)).days)
        current["time"] = {
            "all_day": True,
            "start": original_date.isoformat(),
            "end": (original_date + timedelta(days=days)).isoformat(),
            "timezone": event.timezone,
        }
    else:
        selected_local = datetime.fromisoformat(original_occurrence_key)
        duration = datetime.fromisoformat(event.end_local) - datetime.fromisoformat(
            event.start_local
        )
        current["time"] = {
            "all_day": False,
            "start": selected_local.isoformat(timespec="minutes"),
            "end": (selected_local + duration).isoformat(timespec="minutes"),
            "timezone": event.timezone,
        }
    if edit_scope == "occurrence":
        for audience_field in {
            "scope",
            "organizer_member_id",
            "viewer_member_ids",
            "participants",
        }.intersection(patch.model_fields_set):
            patch_value = patch.model_dump(mode="json", include={audience_field})[
                audience_field
            ]
            if patch_value != current[audience_field]:
                fail(
                    "validation_error",
                    "Change event audience for the following occurrences or the whole series.",
                    422,
                )
    for field in patch.model_fields_set:
        current[field] = getattr(patch, field)
    preserve_protected_links = not {
        "school_link",
        "source_links",
        "participants",
    }.intersection(patch.model_fields_set)
    clone_current = dict(current)
    if preserve_protected_links:
        clone_current["school_link"] = None
        clone_current["source_links"] = []

    authorize_event_clone(
        session,
        source=event,
        actor=identity,
        data=EventWrite.model_validate(clone_current),
    )

    claim_event_version(
        session,
        event=event,
        expected_version=expected_version,
        action="saving",
    )

    if edit_scope == "occurrence":
        existing_exception = session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event.id,
                CalendarRecurrenceException.household_id == event.household_id,
                CalendarRecurrenceException.original_occurrence_key
                == (original_occurrence_key or ""),
            )
        )
        if (
            existing_exception is not None
            and existing_exception.override_event_id is not None
        ):
            override = session.scalar(
                select(CalendarEvent).where(
                    CalendarEvent.id == existing_exception.override_event_id,
                    CalendarEvent.household_id == event.household_id,
                )
            )
            if override is None:
                fail("not_found", "Event occurrence not found.", 404)
            override_patch = patch.model_dump(mode="json", exclude_unset=True)
            override_patch["recurrence"] = None
            updated = update_event_no_commit(
                session,
                event=override,
                identity=identity,
                data=EventChanges.model_validate(override_patch),
                expected_version=override.version,
                conflict_acknowledgement_token=conflict_acknowledgement_token,
                record_alerts=False,
            )
            existing_exception.action = "override"
            session.flush()
            record_event_change(
                session,
                household_id=event.household_id,
                actor=identity,
                event=event,
                change={
                    "kind": "updated",
                    "original_occurrence_key": original_occurrence_key,
                    "affected_dates": (original_date.isoformat(),),
                },
            )
            record_validated_conflict_notices(
                session,
                actor=identity,
                event=updated,
                conflict_acknowledgement_token=conflict_acknowledgement_token,
                creating=False,
                root_event=event,
                original_occurrence_key=original_occurrence_key,
                generic_change_kind="updated",
            )
            return updated
        clone_current["recurrence"] = None
        exception = existing_exception or CalendarRecurrenceException(
            event_id=event.id,
            household_id=event.household_id,
            original_occurrence_key=original_occurrence_key or "",
            action="cancel",
        )
        if existing_exception is None:
            session.add(exception)
        session.flush()
        override = create_event_clone_no_commit(
            session,
            source=event,
            actor=identity,
            data=EventWrite.model_validate(clone_current),
            conflict_acknowledgement_token=conflict_acknowledgement_token,
        )
        override.series_parent_id = event.id
        override.created_by_member_id = event.created_by_member_id
        if preserve_protected_links:
            preserve_clone_protected_fields(
                session, source=event, clone=override
            )
        exception.action = "override"
        exception.override_event_id = override.id
        session.flush()
        record_event_change(
            session,
            household_id=event.household_id,
            actor=identity,
            event=event,
            change={
                "kind": "updated",
                "original_occurrence_key": original_occurrence_key,
                "affected_dates": (original_date.isoformat(),),
            },
        )
        record_validated_conflict_notices(
            session,
            actor=identity,
            event=override,
            conflict_acknowledgement_token=conflict_acknowledgement_token,
            creating=False,
            root_event=event,
            original_occurrence_key=original_occurrence_key,
            generic_change_kind="updated",
        )
        return override

    if edit_scope != "following":
        fail("validation_error", "Unsupported recurrence edit scope.", 422)
    root_recurrence, successor_recurrence = split_recurrence_rules(
        event,
        original_occurrence_key=original_occurrence_key,
    )
    event.recurrence_json = json.dumps(root_recurrence, separators=(",", ":"))
    clone_current["recurrence"] = successor_recurrence
    successor = create_event_clone_no_commit(
        session,
        source=event,
        actor=identity,
        data=EventWrite.model_validate(clone_current),
        conflict_acknowledgement_token=conflict_acknowledgement_token,
    )
    successor.series_parent_id = event.id
    successor.created_by_member_id = event.created_by_member_id
    if preserve_protected_links:
        preserve_clone_protected_fields(session, source=event, clone=successor)
    # Move future exception ownership without changing original occurrence keys.
    for exception in session.scalars(
        select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == event.id,
            CalendarRecurrenceException.household_id == event.household_id,
        )
    ):
        if original_occurrence_date(exception.original_occurrence_key) >= original_date:
            exception.event_id = successor.id
    for response in session.scalars(
        select(CalendarEventOccurrenceResponse).where(
            CalendarEventOccurrenceResponse.event_id == event.id,
            CalendarEventOccurrenceResponse.household_id == event.household_id,
        )
    ):
        if original_occurrence_date(response.original_occurrence_key) >= original_date:
            # The successor recreates the same participant keys before this move.
            response.event_id = successor.id
    session.flush()
    record_event_change(
        session,
        household_id=event.household_id,
        actor=identity,
        event=event,
        change={"kind": "split", "affected_dates": (original_date.isoformat(),)},
    )
    record_validated_conflict_notices(
        session,
        actor=identity,
        event=successor,
        conflict_acknowledgement_token=conflict_acknowledgement_token,
        creating=False,
        root_event=event,
        generic_change_kind="split",
    )
    return successor


def cancel_event_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    expected_version: int,
    edit_scope: str = "series",
    original_occurrence_key: str | None = None,
) -> CalendarEvent:
    require_event_manage(session, event=event, actor=identity)
    if event.recurrence_json is None:
        if edit_scope != "series":
            fail("validation_error", "A single event supports only series scope.", 422)
        claim_event_version(
            session, event=event, expected_version=expected_version, action="cancelling"
        )
        event.status = "cancelled"
    elif edit_scope == "occurrence":
        original_occurrence_key = canonical_occurrence_key(event, original_occurrence_key)
        claim_event_version(
            session, event=event, expected_version=expected_version, action="cancelling"
        )
        exception = session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event.id,
                CalendarRecurrenceException.household_id == event.household_id,
                CalendarRecurrenceException.original_occurrence_key
                == (original_occurrence_key or ""),
            )
        )
        if exception is None:
            exception = CalendarRecurrenceException(
                event_id=event.id,
                household_id=event.household_id,
                original_occurrence_key=original_occurrence_key or "",
                action="cancel",
            )
            session.add(exception)
        else:
            # Keep any override reference so its detached row remains excluded
            # from standalone range reads while the stable key is cancelled.
            exception.action = "cancel"
    elif edit_scope == "following":
        original_occurrence_key = canonical_occurrence_key(event, original_occurrence_key)
        selected_date = parse_original_occurrence(event, original_occurrence_key).date()
        claim_event_version(
            session, event=event, expected_version=expected_version, action="cancelling"
        )
        first_date = datetime.fromisoformat(event.start_local).date()
        if selected_date <= first_date:
            event.status = "cancelled"
        else:
            recurrence = json.loads(event.recurrence_json)
            recurrence["end"] = {
                "kind": "on_date",
                "date": (selected_date - timedelta(days=1)).isoformat(),
            }
            event.recurrence_json = json.dumps(recurrence, separators=(",", ":"))
    elif edit_scope == "series":
        claim_event_version(
            session, event=event, expected_version=expected_version, action="cancelling"
        )
        event.status = "cancelled"
    else:
        fail("validation_error", "Unsupported recurrence cancellation scope.", 422)
    session.flush()
    record_event_change(
        session,
        household_id=event.household_id,
        actor=identity,
        event=event,
        change={
            "kind": "cancelled",
            "original_occurrence_key": original_occurrence_key,
            "affected_dates": (event.start_utc.date().isoformat(),),
        },
    )
    return event


def duplicate_event_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    expected_version: int,
    original_occurrence_key: str | None = None,
    title: str | None = None,
    time: Mapping[str, Any] | None = None,
) -> CalendarEvent:
    require_event_manage(session, event=event, actor=identity)
    if event.version != expected_version:
        fail("stale_version", "Event changed; reload before duplicating.", 409, current_version=event.version)
    source = event
    if original_occurrence_key and event.recurrence_json is not None:
        exception = session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event.id,
                CalendarRecurrenceException.household_id == event.household_id,
                CalendarRecurrenceException.original_occurrence_key
                == original_occurrence_key,
            )
        )
        if exception is not None and exception.action == "cancel":
            fail("not_found", "Event occurrence not found.", 404)
        if exception is not None and exception.override_event_id is not None:
            source = session.scalar(
                select(CalendarEvent).where(
                    CalendarEvent.id == exception.override_event_id,
                    CalendarEvent.household_id == event.household_id,
                )
            ) or event
    data = stored_event_write(session, source).model_dump(mode="json")
    if original_occurrence_key and event.recurrence_json is not None and source is event:
        occurrence_date = original_occurrence_date(original_occurrence_key)
        if event.all_day:
            duration_days = max(
                1,
                (date.fromisoformat(event.end_local) - date.fromisoformat(event.start_local)).days,
            )
            data["time"] = {
                "all_day": True,
                "start": occurrence_date.isoformat(),
                "end": (occurrence_date + timedelta(days=duration_days)).isoformat(),
                "timezone": event.timezone,
            }
        else:
            start_local = datetime.fromisoformat(original_occurrence_key)
            data["time"] = {
                "all_day": False,
                "start": start_local.isoformat(timespec="minutes"),
                "end": (start_local + (event.end_utc - event.start_utc)).isoformat(
                    timespec="minutes"
                ),
                "timezone": event.timezone,
            }
        data["recurrence"] = None
    if title is not None:
        data["title"] = title
    if time is not None:
        data["time"] = dict(time)
    data["reminder_rules"] = []
    data["source_links"] = []
    data["school_link"] = None
    return create_event_no_commit(session, identity=identity, data=EventWrite.model_validate(data))


from app.services.calendar.recurrence_impact import recurrence_impact


__all__ = [
    "cancel_event_no_commit",
    "duplicate_event_no_commit",
    "recurrence_impact",
    "update_with_scope_no_commit",
]
