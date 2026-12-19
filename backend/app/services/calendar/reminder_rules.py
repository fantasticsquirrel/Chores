"""Recipient-private Calendar reminder rule resolution."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
import json
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarEventTransportLeg, CalendarMember
from app.models.calendar_alerts import CalendarReminderPreference
from app.models.identity import User
from app.services.calendar.schedule import ScheduleError, resolve_local_time
from app.services.notification_preferences import get_user_notification_settings, notification_channel_enabled

VALID_CHANNELS = {"in_app", "browser_push", "native_push"}


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _decode_list(raw: str) -> list[dict[str, Any]]:
    try:
        value = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return []
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def reminder_user_member_id(session: Session, user: User) -> str | None:
    """Resolve the user's active Calendar person without widening household scope."""
    row = session.scalar(select(CalendarMember.id).where(
        CalendarMember.household_id == user.household_id,
        CalendarMember.active_until.is_(None),
        or_(
            CalendarMember.user_id == user.id,
            CalendarMember.child_id == user.child_id if user.child_id is not None else False,
        ),
    ).limit(1))
    return row


def effective_reminder_rules(
    session: Session,
    *,
    event: CalendarEvent,
    user: User,
    preference: CalendarReminderPreference,
) -> list[dict[str, Any]]:
    """Apply personal defaults/category rules and only the creator's event override."""
    default_raw = (
        preference.default_all_day_rules_json
        if event.all_day
        else preference.default_timed_rules_json
    )
    rules = _decode_list(default_raw)
    tags = set(_decode_scalar_list(event.tags_json))
    for category in _decode_list(preference.categories_json):
        if category.get("tag") in tags:
            candidate = category.get("rules")
            rules = [item for item in candidate if isinstance(item, dict)] if isinstance(candidate, list) else rules
            break
    if reminder_user_member_id(session, user) == event.created_by_member_id:
        event_rules = _decode_list(event.reminder_rules_json)
        if event_rules:
            rules = event_rules
    return rules[:5]


def _decode_scalar_list(raw: str) -> list[str]:
    try:
        value = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return []
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def effective_rule_channels(
    session: Session,
    *,
    user: User,
    preference: CalendarReminderPreference,
    rule: dict[str, Any],
) -> list[str]:
    """Intersect a rule with personal Calendar consent at materialization time."""
    settings = get_user_notification_settings(session, user.id)["calendar"]
    requested = list(dict.fromkeys(rule.get("channels") or ["in_app"]))
    result: list[str] = []
    for channel in requested:
        if channel not in VALID_CHANNELS or not notification_channel_enabled(settings, channel):
            continue
        if channel == "browser_push" and preference.browser_push_state != "enabled":
            continue
        if channel == "native_push" and preference.native_push_state != "enabled":
            continue
        result.append(channel)
    return result


def _transport_leave_at(session: Session, event: CalendarEvent, user: User) -> datetime | None:
    member_id = reminder_user_member_id(session, user)
    if member_id is None:
        return None
    values: list[datetime] = []
    rows = session.scalars(select(CalendarEventTransportLeg).where(
        CalendarEventTransportLeg.event_id == event.id,
        CalendarEventTransportLeg.household_id == event.household_id,
        CalendarEventTransportLeg.driver_member_id == member_id,
    )).all()
    for leg in rows:
        try:
            local = datetime.fromisoformat(leg.start_local)
            resolved = resolve_local_time(
                local,
                leg.timezone,
                fold=1 if leg.offset_choice == "later" else 0,
            )
        except (ScheduleError, ValueError, ZoneInfoNotFoundError):
            continue
        if resolved is not None:
            values.append(resolved.astimezone(UTC))
    return min(values) if values else None


def reminder_due_at(
    session: Session,
    *,
    event: CalendarEvent,
    user: User,
    rule: dict[str, Any],
    occurrence_start: datetime | None = None,
) -> datetime | None:
    """Resolve one rule without substituting event start for missing travel data."""
    start = _aware(occurrence_start or event.start_utc)
    kind = rule.get("kind")
    if kind == "none":
        return None
    if kind == "at_start":
        return start
    if kind == "time_to_leave":
        leave_at = _transport_leave_at(session, event, user)
        if leave_at is not None and occurrence_start is not None:
            leave_at += start - _aware(event.start_utc)
        return leave_at
    if kind == "offset":
        amount = rule.get("amount")
        unit = rule.get("unit")
        maxima = {"minutes": 525_600, "hours": 8_760, "days": 365, "weeks": 52}
        if type(amount) is not int or unit not in maxima or not 0 <= amount <= maxima[unit]:
            return None
        try:
            return start - timedelta(**{unit: amount})
        except OverflowError:
            return None
    if kind == "local_time":
        try:
            zone = ZoneInfo(event.timezone)
            local_clock = time.fromisoformat(str(rule.get("local_time")))
        except (ZoneInfoNotFoundError, ValueError):
            return None
        event_day = start.astimezone(zone).date()
        if event.all_day:
            event_day -= timedelta(days=1)
        local_value = datetime.combine(event_day, local_clock)
        try:
            resolved = resolve_local_time(
                local_value,
                event.timezone,
                fold=1 if event.start_offset_choice == "later" else 0,
            )
        except ScheduleError:
            return None
        return resolved.astimezone(UTC) if resolved is not None else None
    return None


__all__ = [
    "VALID_CHANNELS",
    "effective_reminder_rules",
    "effective_rule_channels",
    "reminder_due_at",
    "reminder_user_member_id",
]
