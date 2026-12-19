from __future__ import annotations

import base64
from datetime import UTC, date, datetime
import json

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.identity import User
from app.services.calendar.access import CalendarError, require_event_manage
from app.services.calendar.recurrence_lifecycle import original_occurrence_date
from app.services.calendar.scoped_trash import (
    ScopedTrashRecord,
    scoped_record_for_event,
    validate_restore_source_access,
)
from app.services.calendar.scoped_trash_storage import as_utc


def _cursor_value(event: CalendarEvent) -> str:
    raw = json.dumps(
        [as_utc(event.deleted_at).isoformat(), event.id], separators=(",", ":")
    ).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str | None) -> tuple[datetime, str] | None:
    if cursor is None:
        return None
    from app.services.calendar.access import fail

    try:
        decoded = json.loads(
            base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        )
        if not isinstance(decoded, list) or len(decoded) != 2:
            raise ValueError
        deleted_at = datetime.fromisoformat(decoded[0])
        if deleted_at.tzinfo is None or not isinstance(decoded[1], str):
            raise ValueError
        return deleted_at.astimezone(UTC), decoded[1]
    except (ValueError, TypeError, UnicodeDecodeError, json.JSONDecodeError):
        fail("validation_error", "Calendar trash cursor is invalid.", 422)


def trash_page(
    session: Session,
    *,
    identity: User,
    cursor: str | None,
    limit: int,
) -> dict:
    now = datetime.now(UTC)
    cursor_value = _decode_cursor(cursor)
    conditions = [
        CalendarEvent.household_id == identity.household_id,
        CalendarEvent.deleted_at.is_not(None),
        CalendarEvent.recoverable_until > now,
    ]
    if cursor_value is not None:
        deleted_at, event_id = cursor_value
        conditions.append(
            or_(
                CalendarEvent.deleted_at < deleted_at,
                and_(
                    CalendarEvent.deleted_at == deleted_at,
                    CalendarEvent.id < event_id,
                ),
            )
        )
    candidates = list(
        session.scalars(
            select(CalendarEvent)
            .where(*conditions)
            .order_by(CalendarEvent.deleted_at.desc(), CalendarEvent.id.desc())
            .limit(10_001)
        )
    )
    authorized: list[ScopedTrashRecord] = []
    for event in candidates:
        try:
            record = scoped_record_for_event(session, event=event)
            require_event_manage(session, event=event, actor=identity)
            if record.parent is not None:
                require_event_manage(session, event=record.parent, actor=identity)
            validate_restore_source_access(session, event=event, identity=identity)
        except CalendarError:
            continue
        authorized.append(record)
        if len(authorized) > limit:
            break
    if len(candidates) == 10_001 and len(authorized) <= limit:
        from app.services.calendar.access import fail

        fail("page_incomplete", "Calendar trash coverage is incomplete.", 422)
    page = authorized[:limit]
    return {
        "items": [trash_item(record) for record in page],
        "next_cursor": (
            _cursor_value(page[-1].event) if len(authorized) > limit and page else None
        ),
    }


def trash_item(record: ScopedTrashRecord) -> dict:
    event = record.event
    key = record.original_occurrence_key
    return {
        "event_id": event.id,
        "title": event.title,
        "version": event.version,
        "edit_scope": record.edit_scope,
        "original_occurrence_key": key,
        "occurrence_date": (
            original_occurrence_date(key).isoformat()
            if key
            else (
                date.fromisoformat(event.start_local).isoformat()
                if event.all_day
                else datetime.fromisoformat(event.start_local).date().isoformat()
            )
        ),
        "deleted_at": as_utc(event.deleted_at).isoformat().replace("+00:00", "Z"),
        "recoverable_until": as_utc(event.recoverable_until)
        .isoformat()
        .replace("+00:00", "Z"),
        "restore": {
            "event_id": event.id,
            "expected_version": event.version,
            "edit_scope": record.edit_scope,
            "original_occurrence_key": key,
        },
    }


__all__ = ["trash_item", "trash_page"]
