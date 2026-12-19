from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Mapping

from app.services.calendar.availability_core import PublicConflict, ConflictSeverity
from app.services.calendar.schedule import ScheduleError, resolve_local_time


def value(source: object, name: str, default: Any = None) -> Any:
    if isinstance(source, Mapping):
        return source.get(name, default)
    return getattr(source, name, default)


def aware_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def resolved_or_next(local_value: datetime, zone: str, *, fold: int = 0) -> datetime:
    from app.services.calendar.schedule import NonexistentLocalTimeError

    try:
        return resolve_local_time(local_value, zone, fold=fold)
    except NonexistentLocalTimeError as exc:
        return exc.alternative


def shifted_local_interval(
    *,
    event_local_start: datetime,
    occurrence_local_start: datetime,
    interval_start: str,
    interval_end: str,
    zone: str,
    offset_choice: str | None = None,
) -> tuple[datetime, datetime]:
    base_start = datetime.fromisoformat(interval_start)
    base_end = datetime.fromisoformat(interval_end)
    if base_start.tzinfo is not None or base_end.tzinfo is not None or base_end <= base_start:
        raise ScheduleError("Stored Calendar interval is invalid.")
    shifted_start = occurrence_local_start + (base_start - event_local_start)
    shifted_end = occurrence_local_start + (base_end - event_local_start)
    start = resolve_local_time(shifted_start, zone, fold=1 if offset_choice == "later" else 0).astimezone(UTC)
    end = resolve_local_time(shifted_end, zone, fold=1 if offset_choice == "later" else 0).astimezone(UTC)
    return start, end


def public_conflict(conflict: PublicConflict, zone: str, resource_ids: set[str]) -> dict[str, object]:
    from app.services.calendar.schedule import get_zone

    zone_info = get_zone(zone)
    start = conflict.overlap_start.astimezone(zone_info).replace(tzinfo=None).isoformat(timespec="minutes")
    end = conflict.overlap_end.astimezone(zone_info).replace(tzinfo=None).isoformat(timespec="minutes")
    subject_kind = "resource" if conflict.subject_id in resource_ids or conflict.subject_kind == "resource" else "member"
    reason = conflict.reason
    if conflict.severity is ConflictSeverity.UNKNOWN:
        reason = "availability_unknown"
    return {
        "subject_kind": subject_kind,
        "subject_id": conflict.subject_id,
        "start": start,
        "end": end,
        "timezone": zone,
        "severity": conflict.severity.value,
        "reason": reason,
        "label": conflict.label,
    }



__all__ = ["aware_utc", "public_conflict", "resolved_or_next", "shifted_local_interval", "value"]
