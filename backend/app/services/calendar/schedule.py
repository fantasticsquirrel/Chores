from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Callable, Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


MAX_EVENT_DURATION = timedelta(days=366)
MAX_GAP_SEARCH_MINUTES = 2 * 24 * 60


class ScheduleError(ValueError):
    code = "INVALID_SCHEDULE"

    def __init__(self, message: str) -> None:
        super().__init__(message)


class UnknownTimeZoneError(ScheduleError):
    code = "UNKNOWN_TIME_ZONE"


class AmbiguousLocalTimeError(ScheduleError):
    code = "AMBIGUOUS_LOCAL_TIME"

    def __init__(self, alternatives: tuple[datetime, datetime]) -> None:
        super().__init__("Local time is ambiguous; choose an offset.")
        self.alternatives = alternatives


class NonexistentLocalTimeError(ScheduleError):
    code = "NONEXISTENT_LOCAL_TIME"

    def __init__(self, alternative: datetime) -> None:
        super().__init__("Local time does not exist in this time zone.")
        self.alternative = alternative


class InvalidIntervalError(ScheduleError):
    code = "INVALID_INTERVAL"


class ScheduleLimitError(ScheduleError):
    code = "SCHEDULE_LIMIT_EXCEEDED"


class ScheduleConflictError(ScheduleError):
    code = "SCHEDULE_CONFLICT"


@dataclass(frozen=True, slots=True)
class ScheduleValidation:
    starts_at: datetime
    ends_at: datetime
    timezone: str
    warnings: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ConflictResult:
    blocking: bool
    changed: bool = False
    conflict_token: str | None = None
    conflicts: tuple[object, ...] = ()


def get_zone(zone_name: str) -> ZoneInfo:
    if not isinstance(zone_name, str) or not zone_name or len(zone_name) > 64:
        raise UnknownTimeZoneError("Unknown time zone.")
    try:
        return ZoneInfo(zone_name)
    except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
        raise UnknownTimeZoneError("Unknown time zone.") from exc


def _candidate_round_trips(local_value: datetime, zone: ZoneInfo, fold: int) -> datetime | None:
    candidate = local_value.replace(tzinfo=zone, fold=fold)
    round_trip = candidate.astimezone(UTC).astimezone(zone)
    if round_trip.replace(tzinfo=None) != local_value:
        return None
    return candidate


def _first_valid_later_time(local_value: datetime, zone: ZoneInfo) -> datetime:
    for minutes in range(1, MAX_GAP_SEARCH_MINUTES + 1):
        probe = local_value + timedelta(minutes=minutes)
        candidate = _candidate_round_trips(probe, zone, 0)
        if candidate is not None:
            return candidate
    raise ScheduleLimitError("Could not find a valid local-time alternative within two days.")


def resolve_local_time(
    local_value: datetime,
    zone_name: str,
    *,
    fold: int | None = None,
    recurring: bool = False,
) -> datetime | None:
    """Resolve a naive wall time without silently normalizing DST gaps/overlaps.

    `recurring` is accepted for an explicit common call shape; recurrence expansion
    catches `NonexistentLocalTimeError` and skips that occurrence. One-off callers
    receive the same structured exception and its safe next-valid alternative.
    """

    if not isinstance(local_value, datetime) or local_value.tzinfo is not None:
        raise ScheduleError("Local time must be a timezone-naive datetime.")
    if fold not in (None, 0, 1):
        raise ScheduleError("Fold must be 0 or 1.")

    zone = get_zone(zone_name)
    first = _candidate_round_trips(local_value, zone, 0)
    second = _candidate_round_trips(local_value, zone, 1)
    if first is None and second is None:
        if recurring:
            return None
        raise NonexistentLocalTimeError(_first_valid_later_time(local_value, zone))
    if first is not None and second is not None and first.utcoffset() != second.utcoffset():
        if fold is None:
            choices = tuple(sorted((first, second), key=lambda item: item.astimezone(UTC)))
            raise AmbiguousLocalTimeError((choices[0], choices[1]))
        return first if fold == 0 else second
    return first if first is not None else second  # type: ignore[return-value]


def validate_interval(start: datetime, end: datetime, *, max_duration: timedelta = MAX_EVENT_DURATION) -> None:
    if start.tzinfo is None or end.tzinfo is None:
        raise InvalidIntervalError("Interval bounds must include UTC offsets.")
    duration = end.astimezone(UTC) - start.astimezone(UTC)
    if duration <= timedelta(0):
        raise InvalidIntervalError("Interval end must be after its start.")
    if duration > max_duration:
        raise InvalidIntervalError("Interval exceeds the maximum duration.")


def _value(source: object, name: str, default: Any = None) -> Any:
    if isinstance(source, dict):
        return source.get(name, default)
    return getattr(source, name, default)


def validate_event(
    session: object,
    *,
    household_id: int,
    identity: object,
    event_data: object,
    existing_event: object | None,
    range_fetcher: Callable[..., Sequence[object]],
) -> ScheduleValidation:
    """Core write hook: validate temporal data without widening authorization.

    The callback is intentionally not invoked here: conflict-sensitive writes use
    `recheck_conflicts` after persistence, so validation cannot race against a second
    independently fetched view or recurse through the public range service.
    """

    del session, household_id, identity, existing_event, range_fetcher
    starts_at = _value(event_data, "starts_at")
    ends_at = _value(event_data, "ends_at")
    zone_name = _value(event_data, "timezone") or _value(event_data, "recurrence_timezone") or "UTC"
    get_zone(zone_name)
    if not isinstance(starts_at, datetime) or not isinstance(ends_at, datetime):
        raise InvalidIntervalError("Event start and end are required.")
    validate_interval(starts_at, ends_at)
    recurrence = _value(event_data, "recurrence_rule", _value(event_data, "recurrence"))
    if recurrence is not None:
        from app.services.calendar.recurrence import parse_recurrence_rule

        parse_recurrence_rule(
            recurrence.model_dump(mode="json") if hasattr(recurrence, "model_dump") else recurrence
        )
    return ScheduleValidation(starts_at=starts_at, ends_at=ends_at, timezone=zone_name)


def expand_occurrences(
    *,
    event: object,
    range_start: datetime,
    range_end: datetime,
    exceptions: Sequence[object],
) -> list[object]:
    from app.services.calendar.recurrence import expand_event_recurrence

    return list(
        expand_event_recurrence(
            event=event,
            window_start=range_start,
            window_end=range_end,
            exceptions=exceptions,
        )
    )


def recheck_conflicts(
    session: object,
    *,
    household_id: int,
    identity: object,
    event: object,
    range_fetcher: Callable[..., Sequence[object]],
) -> ConflictResult:
    """Core save hook using only its household-scoped internal occurrence fetcher."""

    del identity
    from app.services.calendar.availability import (
        CandidateInterval,
        candidate_and_busy_from_core,
        classify_conflicts,
        classify_recurring_conflicts,
    )
    from app.services.calendar.recurrence import expand_event_recurrence

    starts_at = _value(event, "starts_at")
    ends_at = _value(event, "ends_at")
    if not isinstance(starts_at, datetime) or not isinstance(ends_at, datetime):
        raise InvalidIntervalError("Persisted event has invalid bounds.")
    validate_interval(starts_at, ends_at)

    participants = tuple(_value(item, "person_id") for item in (_value(event, "participants", ()) or ()))
    participants = tuple(item for item in participants if isinstance(item, str))
    resources = tuple(_value(item, "resource_id") for item in (_value(event, "resources", ()) or ()))
    resources = tuple(item for item in resources if isinstance(item, str))
    if not participants and not resources:
        return ConflictResult(blocking=False)
    recurrence_rule = _value(event, "recurrence_rule", _value(event, "recurrence_json"))
    candidate_bounds = [(starts_at, ends_at)]
    if recurrence_rule:
        expanded = expand_event_recurrence(
            event=event,
            window_start=starts_at,
            window_end=starts_at + timedelta(days=90),
            exceptions=(),
        )
        if len(expanded) > 100:
            raise ScheduleLimitError("Recurring conflict check exceeded 100 occurrences.")
        candidate_bounds = [(item.start_utc, item.end_utc) for item in expanded]
        if not candidate_bounds:
            raise ScheduleConflictError("Recurrence has no valid occurrences in the checked horizon.")
    # Core range reads already include earlier events that overlap the half-open
    # window; widening by the maximum event duration would expand daily series
    # hundreds of irrelevant times and could hit the occurrence bound.
    fetch_start = min(start for start, _ in candidate_bounds)
    fetch_end = max(end for _, end in candidate_bounds)
    rows_by_identity: dict[tuple[object, object, object], object] = {}
    if participants:
        for row in range_fetcher(
            session,
            household_id=household_id,
            range_start=fetch_start,
            range_end=fetch_end,
            person_ids=participants,
            resource_ids=None,
            exclude_event_id=_value(event, "id"),
        ):
            rows_by_identity[
                (_value(row, "event_id"), _value(row, "start_utc", _value(row, "starts_at")), _value(row, "end_utc", _value(row, "ends_at")))
            ] = row
    if resources:
        for row in range_fetcher(
            session,
            household_id=household_id,
            range_start=fetch_start,
            range_end=fetch_end,
            person_ids=None,
            resource_ids=resources,
            exclude_event_id=_value(event, "id"),
        ):
            rows_by_identity[
                (_value(row, "event_id"), _value(row, "start_utc", _value(row, "starts_at")), _value(row, "end_utc", _value(row, "ends_at")))
            ] = row
    rows = tuple(rows_by_identity.values())
    candidate, busy = candidate_and_busy_from_core(event, rows)
    if len(candidate_bounds) > 1:
        candidates = tuple(
            CandidateInterval(
                start,
                end,
                candidate.required_subject_ids,
                candidate.optional_subject_ids,
                candidate.resource_ids,
                candidate.exclude_event_id,
            )
            for start, end in candidate_bounds
        )
        result = classify_recurring_conflicts(candidates, busy)
    else:
        result = classify_conflicts(candidate, busy)
    return ConflictResult(
        blocking=any(item.severity.value in {"blocking", "unknown"} for item in result.conflicts),
        conflicts=result.conflicts,
    )
