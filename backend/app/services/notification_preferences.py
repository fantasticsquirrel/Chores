"""Notification preference defaults, persistence, and merging."""

from datetime import UTC, datetime, time, timedelta
import json
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import NotificationPreference
from app.modules import MODULE_CHORES

MODULE_CALENDAR = "calendar"

DEFAULT_CHORE_NOTIFICATION_SETTINGS: dict[str, Any] = {
    "in_app_enabled": True,
    "push_enabled": False,
    "daily_digest_enabled": True,
    "daily_digest_time": "08:00",
    "due_soon_enabled": True,
    "due_soon_hours": 24,
    "approval_notifications_enabled": True,
    "quiet_hours_start": "21:00",
    "quiet_hours_end": "07:00",
}

DEFAULT_CALENDAR_NOTIFICATION_SETTINGS: dict[str, Any] = {
    "in_app_enabled": True,
    "browser_push_enabled": False,
    "native_push_enabled": False,
    "invitations": True,
    "upcoming": True,
    "request_decisions": True,
    "changes": True,
    "cancellations": True,
    "conflict_alerts": True,
    "morning_digest": False,
    "weekly_digest": False,
    "quiet_hours_enabled": True,
    "quiet_hours_start": "21:00",
    "quiet_hours_end": "07:00",
    "quiet_hours_timezone": "UTC",
}


def _merged_settings(raw: str | None, defaults: dict[str, Any] = DEFAULT_CHORE_NOTIFICATION_SETTINGS) -> dict[str, Any]:
    values = dict(defaults)
    if raw:
        try:
            decoded = json.loads(raw)
        except json.JSONDecodeError:
            decoded = {}
        if isinstance(decoded, dict):
            values.update(decoded)
    return values


def get_user_notification_settings(session: Session, user_id: int) -> dict[str, dict[str, Any]]:
    rows = {row.module_key: row for row in session.scalars(select(NotificationPreference).where(
        NotificationPreference.user_id == user_id,
        NotificationPreference.module_key.in_((MODULE_CHORES, MODULE_CALENDAR)),
    )).all()}
    return {
        MODULE_CHORES: _merged_settings(rows.get(MODULE_CHORES).settings_json if rows.get(MODULE_CHORES) else None),
        MODULE_CALENDAR: _merged_settings(
            rows.get(MODULE_CALENDAR).settings_json if rows.get(MODULE_CALENDAR) else None,
            DEFAULT_CALENDAR_NOTIFICATION_SETTINGS,
        ),
    }


def update_user_notification_settings(session: Session, user_id: int, module_key: str, updates: dict[str, Any]) -> dict[str, Any]:
    if module_key not in {MODULE_CHORES, MODULE_CALENDAR}:
        raise ValueError("Unsupported notification module.")
    if module_key == MODULE_CALENDAR:
        for key in ("quiet_hours_start", "quiet_hours_end"):
            if key in updates and updates[key] is not None:
                try:
                    time.fromisoformat(str(updates[key]))
                except ValueError as exc:
                    raise ValueError("Calendar quiet hours must use HH:MM.") from exc
        if updates.get("quiet_hours_timezone") is not None:
            try:
                ZoneInfo(str(updates["quiet_hours_timezone"]))
            except ZoneInfoNotFoundError as exc:
                raise ValueError("Unknown quiet-hours timezone.") from exc
    row = session.scalar(select(NotificationPreference).where(
        NotificationPreference.user_id == user_id,
        NotificationPreference.module_key == module_key,
    ))
    defaults = DEFAULT_CHORE_NOTIFICATION_SETTINGS if module_key == MODULE_CHORES else DEFAULT_CALENDAR_NOTIFICATION_SETTINGS
    settings = _merged_settings(row.settings_json if row else None, defaults)
    allowed_keys = settings.keys() | ({"native_push_enabled"} if module_key == MODULE_CHORES else set())
    settings.update({key: value for key, value in updates.items() if value is not None and key in allowed_keys})
    now = datetime.now(UTC)
    if row is None:
        session.add(NotificationPreference(user_id=user_id, module_key=module_key, settings_json=json.dumps(settings), updated_at=now))
    else:
        row.settings_json = json.dumps(settings)
        row.updated_at = now
    session.commit()
    return settings


def notification_channel_enabled(settings: dict[str, Any], channel: str) -> bool:
    if channel == "in_app":
        return settings.get("in_app_enabled") is not False
    if channel == "browser_push":
        return settings.get("browser_push_enabled", settings.get("push_enabled", False)) is True
    if channel == "native_push":
        return settings.get("native_push_enabled", settings.get("push_enabled", False)) is True
    return False


def quiet_hours_end(
    now: datetime,
    timezone_name: str,
    settings: dict[str, Any],
) -> datetime | None:
    if settings.get("quiet_hours_enabled") is False:
        return None
    start_raw = settings.get("quiet_hours_start") or ""
    end_raw = settings.get("quiet_hours_end") or ""
    if not start_raw or not end_raw or start_raw == end_raw:
        return None
    try:
        start = time.fromisoformat(start_raw)
        end = time.fromisoformat(end_raw)
    except ValueError:
        return None
    try:
        zone = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError:
        zone = ZoneInfo("UTC")
    local = now.astimezone(zone)
    local_time = local.timetz().replace(tzinfo=None)
    in_quiet = (local_time >= start or local_time < end) if start > end else start <= local_time < end
    if not in_quiet:
        return None
    end_date = local.date() + timedelta(days=1 if start > end and local_time >= start else 0)
    return datetime.combine(end_date, end, tzinfo=zone).astimezone(UTC)


__all__ = [
    "DEFAULT_CHORE_NOTIFICATION_SETTINGS",
    "DEFAULT_CALENDAR_NOTIFICATION_SETTINGS",
    "MODULE_CALENDAR",
    "MODULE_CHORES",
    "get_user_notification_settings",
    "quiet_hours_end",
    "notification_channel_enabled",
    "update_user_notification_settings",
]
