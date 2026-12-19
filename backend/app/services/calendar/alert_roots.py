"""Shared Calendar alert-root selection matching range root identity."""

from __future__ import annotations

from typing import Any

from sqlalchemy import and_, exists, select

from app.models.calendar import CalendarEvent, CalendarRecurrenceException


def live_alert_root_predicate(event: Any = CalendarEvent):
    """Select live roots by effective identity, never by series ancestry."""
    is_override_target = exists(
        select(CalendarRecurrenceException.id).where(
            CalendarRecurrenceException.household_id == event.household_id,
            CalendarRecurrenceException.override_event_id == event.id,
        )
    )
    return and_(
        event.status.in_(("confirmed", "tentative")),
        event.deleted_at.is_(None),
        ~is_override_target,
    )


__all__ = ["live_alert_root_predicate"]
