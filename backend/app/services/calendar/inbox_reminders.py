"""Response-only Calendar reminder actions for authorized inbox rows."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.calendar_alerts import (
    CalendarReminderMute,
    CalendarReminderPreference,
    CalendarReminderTrigger,
)
from app.models.identity import User
from app.models.notifications import Notification
from app.services.calendar.alert_authorization import (
    active_calendar_user,
    authorized_event_occurrence,
)
from app.services.notification_preferences import (
    get_user_notification_settings,
    notification_channel_enabled,
)


def _utc(value: datetime) -> datetime:
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)


def _db_time(value: datetime) -> datetime:
    return _utc(value).replace(tzinfo=None)


def _includes_in_app(raw: str) -> bool:
    try:
        value = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return False
    return isinstance(value, list) and "in_app" in value


def _metadata_matches(
    metadata: object,
    *,
    notification_id: int,
    trigger: CalendarReminderTrigger,
) -> bool:
    if not isinstance(metadata, Mapping) or set(metadata) != {
        "notification_id",
        "module_key",
        "link",
    }:
        return False
    if (
        metadata.get("notification_id") != notification_id
        or metadata.get("module_key") != "calendar"
    ):
        return False
    link = metadata.get("link")
    if not isinstance(link, Mapping):
        return False
    expected_keys = {"kind", "event_id"}
    if trigger.original_occurrence_key is not None:
        expected_keys.add("original_occurrence_key")
    return (
        set(link) == expected_keys
        and link.get("kind") == "calendar_event"
        and link.get("event_id") == trigger.event_id
        and link.get("original_occurrence_key")
        == trigger.original_occurrence_key
    )


def authorized_inbox_reminders(
    session: Session,
    *,
    notifications: Sequence[Notification],
    user: User,
    link_metadata_by_id: Mapping[int, object],
    now: datetime | None = None,
) -> dict[int, dict[str, object]]:
    """Return actions only for currently authorized queued event reminders.

    The metadata argument is the freshly authorized, server-built inbox link.
    Trigger identifiers never come from stored link metadata or push payloads.
    """
    if not notifications or not active_calendar_user(
        session, user, user.household_id
    ):
        return {}
    current_time = _utc(now or datetime.now(UTC))
    notification_by_id = {
        row.id: row
        for row in notifications
        if row.module_key == "calendar"
        and row.user_id == user.id
        and row.household_id == user.household_id
        and row.in_app_visible
        and (row.expires_at is None or _utc(row.expires_at) > current_time)
    }
    if not notification_by_id:
        return {}
    preference = session.get(CalendarReminderPreference, user.id)
    if (
        preference is None
        or preference.household_id != user.household_id
        or not preference.upcoming
    ):
        return {}
    settings = get_user_notification_settings(session, user.id).get("calendar", {})
    if not notification_channel_enabled(settings, "in_app"):
        return {}

    current = _db_time(current_time)
    rows = list(
        session.scalars(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.notification_id.in_(
                    tuple(notification_by_id)
                ),
                CalendarReminderTrigger.user_id == user.id,
                CalendarReminderTrigger.household_id == user.household_id,
                CalendarReminderTrigger.kind == "upcoming",
                CalendarReminderTrigger.state == "queued",
                CalendarReminderTrigger.event_id.is_not(None),
                CalendarReminderTrigger.request_id.is_(None),
                CalendarReminderTrigger.invalidated_at.is_(None),
                CalendarReminderTrigger.expires_at > current,
                CalendarReminderTrigger.rule_revision == preference.version,
            )
        ).all()
    )
    grouped: dict[int, list[CalendarReminderTrigger]] = defaultdict(list)
    for row in rows:
        if row.notification_id is not None:
            grouped[row.notification_id].append(row)
    candidates = {
        notification_id: values[0]
        for notification_id, values in grouped.items()
        if len(values) == 1
    }
    event_ids = {row.event_id for row in candidates.values() if row.event_id}
    if not event_ids:
        return {}
    events = {
        row.id: row
        for row in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.id.in_(event_ids),
                CalendarEvent.household_id == user.household_id,
            )
        ).all()
    }
    muted = set(
        session.scalars(
            select(CalendarReminderMute.event_id).where(
                CalendarReminderMute.user_id == user.id,
                CalendarReminderMute.household_id == user.household_id,
                CalendarReminderMute.event_id.in_(event_ids),
            )
        ).all()
    )

    result: dict[int, dict[str, object]] = {}
    for notification_id, trigger in candidates.items():
        event = events.get(trigger.event_id)
        notification = notification_by_id[notification_id]
        if (
            event is None
            or notification.category != trigger.kind
            or event.id in muted
            or event.version != trigger.event_version
            or not _includes_in_app(trigger.channels_json)
            or not _metadata_matches(
                link_metadata_by_id.get(notification_id),
                notification_id=notification_id,
                trigger=trigger,
            )
            or authorized_event_occurrence(
                session,
                user=user,
                event_id=event.id,
                original_occurrence_key=trigger.original_occurrence_key,
            )
            is None
        ):
            continue
        result[notification_id] = {
            "id": trigger.id,
            "expires_at": _utc(trigger.expires_at)
            .isoformat()
            .replace("+00:00", "Z"),
            "series": event.recurrence_json is not None,
        }
    return result


__all__ = ["authorized_inbox_reminders"]
