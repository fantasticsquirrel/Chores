"""Deterministic usefulness windows for offline direct-alert delivery."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.services.calendar.schedule import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    ScheduleError,
    resolve_local_time,
)
from app.services.notification_preferences import quiet_hours_end

DIRECT_ALERT_WINDOW = timedelta(hours=24)


def aware_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def epoch_millis(value: datetime) -> int:
    return int(aware_utc(value).timestamp() * 1000)


def _quiet_start_after(
    value: datetime,
    timezone_name: str,
    settings: dict,
) -> datetime | None:
    """Return the next quiet boundary, resolving DST gaps conservatively."""
    if settings.get("quiet_hours_enabled") is False:
        return None
    start_raw = settings.get("quiet_hours_start") or ""
    end_raw = settings.get("quiet_hours_end") or ""
    if not start_raw or not end_raw or start_raw == end_raw:
        return None
    try:
        start = time.fromisoformat(str(start_raw))
        time.fromisoformat(str(end_raw))
    except ValueError:
        return None
    try:
        zone = ZoneInfo(timezone_name)
    except (ZoneInfoNotFoundError, ValueError):
        timezone_name = "UTC"
        zone = ZoneInfo("UTC")
    local = aware_utc(value).astimezone(zone)
    candidate_date = local.date()
    candidate_local = datetime.combine(candidate_date, start)
    if candidate_local <= local.replace(tzinfo=None):
        candidate_local += timedelta(days=1)
    try:
        resolved = resolve_local_time(candidate_local, timezone_name, fold=0)
    except NonexistentLocalTimeError as error:
        resolved = error.alternative
    except AmbiguousLocalTimeError as error:
        resolved = error.alternatives[0]
    except ScheduleError:
        return None
    return resolved.astimezone(UTC) if resolved is not None else None


def project_direct_times(
    *,
    due: datetime,
    expires: datetime | None,
    now: datetime,
    quiet_settings: dict | None = None,
    quiet_timezone: str = "UTC",
) -> tuple[datetime, datetime] | None:
    """Project one alert without allowing offline delivery into quiet hours."""
    current = aware_utc(now)
    original_due = aware_utc(due)
    projected_due = original_due
    if quiet_settings is not None:
        # An overdue alert is actionable now, so current quiet state controls it.
        # Using the old due time here would leak a late alert into tonight's quiet
        # window. The resume boundary is stable for every poll in that window.
        quiet_reference = current if original_due <= current else original_due
        resume = quiet_hours_end(
            quiet_reference,
            quiet_timezone,
            quiet_settings,
        )
        if resume is not None:
            projected_due = aware_utc(resume)
    projected_expiry = min(
        aware_utc(expires) if expires is not None else projected_due + DIRECT_ALERT_WINDOW,
        projected_due + DIRECT_ALERT_WINDOW,
    )
    if quiet_settings is not None:
        next_quiet = _quiet_start_after(
            projected_due,
            quiet_timezone,
            quiet_settings,
        )
        if next_quiet is not None:
            projected_expiry = min(projected_expiry, next_quiet)
    if (
        projected_due < current - DIRECT_ALERT_WINDOW
        or projected_due > current + DIRECT_ALERT_WINDOW
        or projected_expiry <= current
        or projected_expiry <= projected_due
    ):
        return None
    return projected_due, projected_expiry


__all__ = [
    "DIRECT_ALERT_WINDOW",
    "aware_utc",
    "epoch_millis",
    "project_direct_times",
]
