"""Selective alert reconciliation for a detached recurring occurrence."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarRecurrenceException
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.services.calendar.alert_authorization import suppress_calendar_delivery_attempts
from app.services.calendar.alert_roots import live_alert_root_predicate


def reconcile_promoted_occurrence_alerts(
    session: Session,
    *,
    event: CalendarEvent,
    original_occurrence_key: object,
) -> int:
    """Cancel one source occurrence while retaining the rest of its alert stream."""
    key = original_occurrence_key
    if (
        not isinstance(key, str)
        or not key
        or len(key) > 128
        or event.recurrence_json is None
    ):
        raise ValueError("Invalid Calendar occurrence promotion alert change.")
    live_root = session.scalar(
        select(CalendarEvent.id).where(
            CalendarEvent.id == event.id,
            CalendarEvent.household_id == event.household_id,
            live_alert_root_predicate(),
        )
    )
    if live_root is None:
        raise ValueError("Invalid Calendar occurrence promotion alert change.")
    cancellation = session.scalar(
        select(CalendarRecurrenceException.id).where(
            CalendarRecurrenceException.household_id == event.household_id,
            CalendarRecurrenceException.event_id == event.id,
            CalendarRecurrenceException.original_occurrence_key == key,
            CalendarRecurrenceException.action == "cancel",
            CalendarRecurrenceException.override_event_id.is_(None),
        )
    )
    if cancellation is None:
        raise ValueError("Invalid Calendar occurrence promotion alert change.")

    now = datetime.now(UTC).replace(tzinfo=None)
    invalidated = 0
    affected_notification_ids: set[int] = set()
    active_states = {"scheduled", "processing", "queued"}
    for trigger in session.scalars(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.household_id == event.household_id,
            CalendarReminderTrigger.event_id == event.id,
        )
    ).all():
        affected = trigger.original_occurrence_key == key or (
            trigger.original_occurrence_key is None and key == event.start_local
        )
        if affected:
            if trigger.notification_id is not None:
                affected_notification_ids.add(trigger.notification_id)
            if trigger.state in active_states:
                trigger.state = "invalidated"
                trigger.invalidated_at = now
                trigger.invalidation_reason = "event_occurrence_promoted"
                trigger.lease_expires_at = None
                invalidated += 1
        elif trigger.state in active_states:
            trigger.event_version = event.version

    suppressed_notification_ids: list[int] = []
    for link in session.scalars(
        select(CalendarNotificationLink).where(
            CalendarNotificationLink.household_id == event.household_id,
            CalendarNotificationLink.event_id == event.id,
        )
    ).all():
        if (
            link.invalidated_at is None
            and link.target_kind != "generic_removal"
            and (
                link.original_occurrence_key == key
                or link.notification_id in affected_notification_ids
            )
        ):
            link.invalidated_at = now
            link.invalidation_reason = "event_occurrence_promoted"
            suppressed_notification_ids.append(link.notification_id)
            invalidated += 1
    suppress_calendar_delivery_attempts(
        session, notification_ids=suppressed_notification_ids
    )
    session.flush()
    return invalidated


__all__ = ["reconcile_promoted_occurrence_alerts"]
