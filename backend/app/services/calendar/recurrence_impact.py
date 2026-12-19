from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Mapping
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarRecurrenceException
from app.models.identity import User
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.access import fail, require_event_manage
from app.services.calendar.recurrence_lifecycle import (
    canonical_occurrence_key,
    original_occurrence_date,
    parse_original_occurrence,
)
from app.services.calendar.read import fetch_household_occurrences
from app.services.calendar.writing import stored_event_write


def recurrence_impact(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    expected_version: int,
    edit_scope: str,
    original_occurrence_key: str | None,
    changes: EventChanges | Mapping[str, Any],
) -> dict[str, Any]:
    """Preview the bounded recurrence rows affected by a scoped edit."""

    require_event_manage(session, event=event, actor=identity)
    if event.version != expected_version:
        fail(
            "stale_version",
            "Event changed; reload before reviewing recurrence changes.",
            409,
            current_version=event.version,
        )
    if event.recurrence_json is None:
        fail("validation_error", "This event does not repeat.", 422)
    patch = changes if isinstance(changes, EventChanges) else EventChanges.model_validate(changes)
    if edit_scope not in {"occurrence", "following", "series"}:
        fail("validation_error", "Unsupported recurrence edit scope.", 422)
    if edit_scope != "series":
        original_occurrence_key = canonical_occurrence_key(event, original_occurrence_key)
        selected_date = parse_original_occurrence(event, original_occurrence_key).date()
        try:
            selected_local = datetime.fromisoformat(original_occurrence_key or "")
        except ValueError:
            selected_local = datetime.combine(selected_date, datetime.min.time())
        selected_utc = selected_local.replace(tzinfo=ZoneInfo(event.timezone)).astimezone(UTC)
    else:
        selected_date = event.start_utc.date()
        selected_utc = event.start_utc.replace(tzinfo=event.start_utc.tzinfo or UTC)
    horizon_start = selected_utc - timedelta(days=1)
    horizon_end = selected_utc + timedelta(days=90)
    occurrences = fetch_household_occurrences(
        session,
        household_id=event.household_id,
        range_start=horizon_start,
        range_end=horizon_end,
        limit=2001,
    )
    rows = [row for row in occurrences if row.event_id == event.id]
    if edit_scope == "occurrence":
        rows = [
            row
            for row in rows
            if row.original_occurrence_key == original_occurrence_key
        ]
    elif edit_scope == "following":
        rows = [
            row
            for row in rows
            if original_occurrence_date(row.original_occurrence_key) >= selected_date
        ]
    affected_dates = sorted(
        {
            row.start_utc.replace(tzinfo=row.start_utc.tzinfo or UTC)
            .astimezone(ZoneInfo(event.timezone))
            .date()
            .isoformat()
            for row in rows
        }
    )
    exception_rows = list(
        session.scalars(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event.id,
                CalendarRecurrenceException.household_id == event.household_id,
            )
        )
    )
    if edit_scope == "occurrence":
        exception_rows = [
            row
            for row in exception_rows
            if row.original_occurrence_key == original_occurrence_key
        ]
    elif edit_scope == "following":
        exception_rows = [
            row
            for row in exception_rows
            if original_occurrence_date(row.original_occurrence_key) >= selected_date
        ]
    from app.models.calendar_alerts import CalendarReminderTrigger

    reminder_count = session.scalar(
        select(func.count(CalendarReminderTrigger.id)).where(
            CalendarReminderTrigger.household_id == event.household_id,
            CalendarReminderTrigger.event_id == event.id,
            CalendarReminderTrigger.state.in_(("scheduled", "processing", "queued")),
        )
    ) or 0
    warnings: list[dict[str, str]] = []
    if len(rows) >= 100:
        warnings.append(
            {
                "code": "complexity_limit",
                "message": "Impact is bounded to the next 90 days; later dates may also change.",
            }
        )
    # Parse the patch now so malformed audience/time/recurrence shapes cannot
    # receive an apparently safe impact preview. Full authorization remains in
    # the winning update transaction.
    current = stored_event_write(session, event).model_dump(mode="json")
    for field in patch.model_fields_set:
        current[field] = getattr(patch, field)
    EventWrite.model_validate(current)
    return {
        "affected_dates": affected_dates,
        "exception_count": len(exception_rows),
        "reminder_count": int(reminder_count),
        "unresolved_exception_keys": [],
        "warnings": warnings,
    }



__all__ = ["recurrence_impact"]
