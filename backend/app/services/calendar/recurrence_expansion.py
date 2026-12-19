"""Bounded local-calendar recurrence expansion and core-event adaptation."""

from __future__ import annotations

import calendar
import json
from datetime import UTC, date, datetime, timedelta
from typing import Any, Iterator, Mapping, Sequence

from app.services.calendar.recurrence_rules import (
    OccurrenceException,
    RecurrenceFrequency,
    RecurrenceRule,
    RecurrenceSchedule,
    ScheduleOccurrence,
    parse_recurrence_rule,
)
from app.services.calendar.schedule import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    ScheduleError,
    ScheduleLimitError,
    get_zone,
    resolve_local_time,
    validate_interval,
)


MAX_SCAN_STEPS = 100_000
MAX_EXPANSION_DAYS = 3_652_425


def add_months(year: int, month: int, count: int) -> tuple[int, int]:
    absolute = year * 12 + month - 1 + count
    return absolute // 12, absolute % 12 + 1


def _ordinal_date(year: int, month: int, ordinal: int, weekday: int) -> date | None:
    days = calendar.monthcalendar(year, month)
    matches = [week[weekday] for week in days if week[weekday]]
    index = -1 if ordinal == -1 else ordinal - 1
    if not matches or index >= len(matches):
        return None
    return date(year, month, matches[index])


def _monthly_locals(schedule: RecurrenceSchedule, rule: RecurrenceRule, month_index: int) -> tuple[datetime, ...]:
    year, month = add_months(schedule.start_local.year, schedule.start_local.month, month_index * rule.interval)
    days_in_month = calendar.monthrange(year, month)[1]
    if rule.last_day:
        days = (days_in_month,)
    elif rule.ordinal_weekday is not None:
        selected = _ordinal_date(year, month, *rule.ordinal_weekday)
        if selected is None:
            return ()
        days = (selected.day,)
    else:
        requested = rule.month_days or (schedule.start_local.day,)
        days = tuple(
            days_in_month if day > days_in_month and rule.short_month_last_day else day
            for day in requested
            if day <= days_in_month or rule.short_month_last_day
        )
    return tuple(schedule.start_local.replace(year=year, month=month, day=day) for day in sorted(set(days)))


def _yearly_locals(schedule: RecurrenceSchedule, rule: RecurrenceRule, year_index: int) -> tuple[datetime, ...]:
    year = schedule.start_local.year + year_index * rule.interval
    values: list[datetime] = []
    for month in rule.months or (schedule.start_local.month,):
        days_in_month = calendar.monthrange(year, month)[1]
        if rule.ordinal_weekday is not None:
            selected = _ordinal_date(year, month, *rule.ordinal_weekday)
            requested = () if selected is None else (selected.day,)
        elif rule.last_day:
            requested = (days_in_month,)
        else:
            requested = rule.month_days or (schedule.start_local.day,)
        for day in requested:
            selected_month = month
            selected_day = day
            if day > days_in_month:
                if month == 2 and day == 29 and rule.february_29_alternative == "FEB_28":
                    selected_day = 28
                elif month == 2 and day == 29 and rule.february_29_alternative == "MAR_1":
                    selected_month, selected_day = 3, 1
                elif rule.short_month_last_day:
                    selected_day = days_in_month
                else:
                    continue
            values.append(schedule.start_local.replace(year=year, month=selected_month, day=selected_day))
    return tuple(sorted(set(values)))


def iter_local_candidates(schedule: RecurrenceSchedule) -> Iterator[datetime]:
    rule = schedule.rule
    if rule is None:
        yield schedule.start_local
        return
    produced_steps = 0
    if rule.frequency is RecurrenceFrequency.DAILY:
        cursor = schedule.start_local
        while produced_steps < MAX_SCAN_STEPS:
            if not rule.weekdays or cursor.weekday() in rule.weekdays:
                yield cursor
            cursor += timedelta(days=rule.interval)
            produced_steps += 1
    elif rule.frequency is RecurrenceFrequency.WEEKLY:
        weekdays = rule.weekdays or (schedule.start_local.weekday(),)
        week_start = schedule.start_local.date() - timedelta(days=schedule.start_local.weekday())
        while produced_steps < MAX_SCAN_STEPS:
            for weekday in weekdays:
                selected = datetime.combine(
                    week_start + timedelta(days=weekday), schedule.start_local.time()
                )
                if selected >= schedule.start_local:
                    yield selected
            week_start += timedelta(weeks=rule.interval)
            produced_steps += 1
    elif rule.frequency is RecurrenceFrequency.MONTHLY:
        while produced_steps < MAX_SCAN_STEPS:
            for selected in _monthly_locals(schedule, rule, produced_steps):
                if selected >= schedule.start_local:
                    yield selected
            produced_steps += 1
    else:
        while produced_steps < MAX_SCAN_STEPS:
            for selected in _yearly_locals(schedule, rule, produced_steps):
                if selected >= schedule.start_local:
                    yield selected
            produced_steps += 1
    raise ScheduleLimitError("Recurrence scan exceeded its hard limit.")


def _end_for(schedule: RecurrenceSchedule, local_start: datetime, duration: timedelta, fold: int | None) -> tuple[datetime, datetime]:
    start = resolve_local_time(local_start, schedule.zone, fold=fold)
    if schedule.all_day_days is not None:
        end_local = datetime.combine(local_start.date() + timedelta(days=schedule.all_day_days), local_start.time())
        end = resolve_local_time(end_local, schedule.zone, fold=0)
    else:
        end = start.astimezone(UTC) + duration
    start_utc = start.astimezone(UTC)
    end_utc = end.astimezone(UTC)
    validate_interval(start_utc, end_utc, max_duration=timedelta(days=367))
    return start_utc, end_utc


def _overlaps(start: datetime, end: datetime, window_start: datetime, window_end: datetime) -> bool:
    return start < window_end and end > window_start


def _is_rule_occurrence(schedule: RecurrenceSchedule, target: datetime) -> bool:
    rule = schedule.rule
    valid_count = 0
    for candidate in iter_local_candidates(schedule):
        if rule is not None and rule.until is not None and candidate.date() > rule.until:
            return False
        if rule is not None and rule.count is not None and valid_count >= rule.count:
            return False
        try:
            resolve_local_time(candidate, schedule.zone, fold=schedule.fold)
        except NonexistentLocalTimeError:
            if candidate >= target:
                return False
            continue
        except AmbiguousLocalTimeError:
            pass
        valid_count += 1
        if candidate == target:
            return True
        if candidate > target:
            return False
    return False


def expand_recurrence(
    schedule: RecurrenceSchedule,
    *,
    window_start: datetime,
    window_end: datetime,
    exceptions: Sequence[OccurrenceException] = (),
    extra_dates: Sequence[datetime] = (),
    limit: int = 500,
) -> list[ScheduleOccurrence]:
    validate_interval(window_start, window_end, max_duration=timedelta(days=MAX_EXPANSION_DAYS))
    if not 1 <= limit <= 2000:
        raise ScheduleLimitError("Occurrence limit must be between 1 and 2000.")
    if len(exceptions) > 2000 or len(extra_dates) > 1000:
        raise ScheduleLimitError("Recurrence exception limit exceeded.")
    exception_map = {item.original_start_local: item for item in exceptions}
    if len(exception_map) != len(exceptions):
        raise ScheduleError("Recurrence exceptions must have unique original starts.")

    result: list[ScheduleOccurrence] = []
    emitted_originals: set[datetime] = set()
    valid_count = 0
    rule = schedule.rule
    local_window_end = window_end.astimezone(get_zone(schedule.zone)).replace(tzinfo=None)
    for original_local in iter_local_candidates(schedule):
        if rule is not None and rule.until is not None and original_local.date() > rule.until:
            break
        if rule is not None and rule.count is not None and valid_count >= rule.count:
            break
        exception = exception_map.get(original_local)
        target_local = exception.moved_start_local if exception and exception.moved_start_local else original_local
        duration = exception.duration if exception and exception.duration else schedule.duration
        fold = exception.fold if exception and exception.fold is not None else schedule.fold
        try:
            start_utc, end_utc = _end_for(schedule, target_local, duration, fold)
        except NonexistentLocalTimeError:
            continue
        except AmbiguousLocalTimeError:
            # Recurrences choose the first instant unless explicitly overridden.
            start_utc, end_utc = _end_for(schedule, target_local, duration, 0)
        valid_count += 1
        emitted_originals.add(original_local)
        if not (exception and exception.cancelled) and _overlaps(start_utc, end_utc, window_start, window_end):
            result.append(
                ScheduleOccurrence(
                    original_start_local=original_local,
                    start_local=target_local,
                    start_utc=start_utc,
                    end_utc=end_utc,
                    moved=target_local != original_local,
                )
            )
            if len(result) > limit:
                raise ScheduleLimitError("Occurrence expansion exceeded its hard limit.")
        if rule is not None and rule.count is None and rule.until is None and original_local > local_window_end:
            break
        if rule is None:
            break

    for exception in exceptions:
        if exception.cancelled or exception.moved_start_local is None or exception.original_start_local in emitted_originals:
            continue
        if not _is_rule_occurrence(schedule, exception.original_start_local):
            raise ScheduleError("Moved exception does not identify an occurrence in this series.")
        duration = exception.duration or schedule.duration
        try:
            start_utc, end_utc = _end_for(schedule, exception.moved_start_local, duration, exception.fold or schedule.fold)
        except NonexistentLocalTimeError:
            continue
        except AmbiguousLocalTimeError:
            start_utc, end_utc = _end_for(schedule, exception.moved_start_local, duration, 0)
        if _overlaps(start_utc, end_utc, window_start, window_end):
            result.append(ScheduleOccurrence(exception.original_start_local, exception.moved_start_local, start_utc, end_utc, True))

    for local_start in extra_dates:
        if local_start.tzinfo is not None:
            raise ScheduleError("Extra recurrence dates must be local naive datetimes.")
        if local_start in emitted_originals:
            continue
        try:
            start_utc, end_utc = _end_for(schedule, local_start, schedule.duration, schedule.fold)
        except NonexistentLocalTimeError:
            continue
        except AmbiguousLocalTimeError:
            start_utc, end_utc = _end_for(schedule, local_start, schedule.duration, 0)
        if _overlaps(start_utc, end_utc, window_start, window_end):
            result.append(ScheduleOccurrence(local_start, local_start, start_utc, end_utc))
    if len(result) > limit:
        raise ScheduleLimitError("Occurrence expansion exceeded its hard limit.")
    result.sort(key=lambda item: (item.start_utc, item.original_start_local))
    return result


def event_value(event: object, name: str, default: Any = None) -> Any:
    if isinstance(event, Mapping):
        return event.get(name, default)
    return getattr(event, name, default)


def _exception_from_core(item: object, zone: str) -> OccurrenceException:
    original = (
        event_value(item, "original_start_at")
        or event_value(item, "original_start")
        or event_value(item, "original_occurrence_key")
    )
    if isinstance(original, str):
        try:
            original = datetime.fromisoformat(original)
        except ValueError as exc:
            raise ScheduleError("Recurrence exception has an invalid original key.") from exc
    if not isinstance(original, datetime):
        raise ScheduleError("Recurrence exception lacks an original start.")
    original_local = original.astimezone(get_zone(zone)).replace(tzinfo=None) if original.tzinfo else original
    action = str(event_value(item, "action", "")).upper()
    override = event_value(item, "override_event")
    moved = event_value(override, "starts_at") if override is not None else event_value(item, "moved_start_at")
    moved_local = moved.astimezone(get_zone(zone)).replace(tzinfo=None) if isinstance(moved, datetime) and moved.tzinfo else moved
    if action.endswith("OVERRIDE") and not isinstance(moved_local, datetime):
        raise ScheduleError("Moved recurrence exception lacks its authorized override event.")
    return OccurrenceException(
        original_start_local=original_local,
        cancelled=action.endswith("CANCEL") or bool(event_value(item, "cancelled", False)),
        moved_start_local=moved_local if isinstance(moved_local, datetime) else None,
    )


def expand_event_recurrence(
    *,
    event: object,
    window_start: datetime,
    window_end: datetime,
    exceptions: Sequence[object],
) -> list[ScheduleOccurrence]:
    starts_at = event_value(event, "start_utc", event_value(event, "starts_at"))
    ends_at = event_value(event, "end_utc", event_value(event, "ends_at"))
    zone = event_value(event, "recurrence_timezone") or event_value(event, "timezone") or "UTC"
    if not isinstance(starts_at, datetime) or not isinstance(ends_at, datetime):
        raise ScheduleError("Event recurrence requires start and end datetimes.")
    validate_interval(starts_at, ends_at, max_duration=timedelta(days=367))
    stored_local_start = event_value(event, "start_local")
    local_start = (
        datetime.fromisoformat(stored_local_start)
        if isinstance(stored_local_start, str)
        else starts_at.astimezone(get_zone(zone)).replace(tzinfo=None)
    )
    raw_rule = event_value(event, "recurrence_json", event_value(event, "recurrence_rule"))
    rule = parse_recurrence_rule(raw_rule)
    rule_policy = raw_rule
    if isinstance(raw_rule, str) and raw_rule.lstrip().startswith("{"):
        try:
            rule_policy = json.loads(raw_rule)
        except json.JSONDecodeError:
            rule_policy = None
    all_day = bool(event_value(event, "all_day", False))
    all_day_days = None
    if all_day:
        local_end_date = ends_at.astimezone(get_zone(zone)).date()
        all_day_days = max(1, (local_end_date - local_start.date()).days)
    schedule = RecurrenceSchedule(
        start_local=local_start,
        duration=ends_at.astimezone(UTC) - starts_at.astimezone(UTC),
        zone=zone,
        rule=rule,
        fold=(
            1
            if event_value(event, "start_offset_choice") == "later"
            or event_value(rule_policy, "ambiguous_time") == "later"
            else 0
        ),
        all_day_days=all_day_days,
    )
    return expand_recurrence(
        schedule,
        window_start=window_start,
        window_end=window_end,
        exceptions=tuple(
            item if isinstance(item, OccurrenceException) else _exception_from_core(item, zone)
            for item in exceptions
        ),
    )


def occurrence_key(local_start: datetime) -> str:
    """Stable original local identity; callers must continue treating it as opaque."""

    if local_start.tzinfo is not None:
        raise ScheduleError("Occurrence keys require a local naive datetime.")
    return local_start.isoformat(timespec="minutes")


__all__ = [
    "add_months",
    "event_value",
    "expand_event_recurrence",
    "expand_recurrence",
    "iter_local_candidates",
    "occurrence_key",
]
