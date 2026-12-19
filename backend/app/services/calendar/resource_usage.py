"""Bounded, household-scoped checks for retiring Calendar resources."""

from __future__ import annotations

import calendar
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
import json
from math import gcd
from typing import Iterator

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent, CalendarEventResource, CalendarEventTransportLeg,
    CalendarRecurrenceException, CalendarResource,
)
from app.services.calendar.access import fail
from app.services.calendar.recurrence import (
    MAX_SCAN_STEPS, RecurrenceFrequency, RecurrenceSchedule, parse_recurrence_rule,
)
from app.services.calendar.schedule import ScheduleError, resolve_local_time


_MAX_RELEVANT_EVENTS, _MAX_EXCEPTIONS = 2_000, 2_000


@dataclass(frozen=True, slots=True)
class _UsageInterval:
    end_local: str
    timezone: str
    offset_choice: str | None = None


def _invalid(message: str) -> None:
    fail("service_unavailable", message, 503)


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC)


def _active(event: CalendarEvent) -> bool:
    return event.deleted_at is None and event.status not in {"cancelled", "deleted"}


def _load_intervals(
    session: Session,
    *,
    row: CalendarResource,
    event_ids: set[str],
) -> dict[str, list[_UsageInterval]]:
    intervals: dict[str, list[_UsageInterval]] = defaultdict(list)
    for reservation in session.scalars(
        select(CalendarEventResource).where(
            CalendarEventResource.household_id == row.household_id,
            CalendarEventResource.resource_id == row.id,
            CalendarEventResource.event_id.in_(event_ids),
        )
    ):
        intervals[reservation.event_id].append(
            _UsageInterval(reservation.end_local, reservation.timezone)
        )
    for leg in session.scalars(
        select(CalendarEventTransportLeg).where(
            CalendarEventTransportLeg.household_id == row.household_id,
            CalendarEventTransportLeg.event_id.in_(event_ids),
        )
    ):
        try:
            resource_ids = json.loads(leg.resource_ids_json)
        except (TypeError, json.JSONDecodeError):
            _invalid("Stored Calendar transport data is invalid.")
        if not isinstance(resource_ids, list) or any(
            not isinstance(value, str) for value in resource_ids
        ):
            _invalid("Stored Calendar transport data is invalid.")
        if row.id in resource_ids:
            intervals[leg.event_id].append(
                _UsageInterval(leg.end_local, leg.timezone, leg.offset_choice)
            )
    return intervals


def _load_exceptions(
    session: Session, *, household_id: int, event_ids: set[str]
) -> dict[str, list[CalendarRecurrenceException]]:
    by_root: dict[str, list[CalendarRecurrenceException]] = defaultdict(list)
    parent_ids = set(
        session.scalars(
            select(CalendarRecurrenceException.event_id).where(
                CalendarRecurrenceException.household_id == household_id,
                CalendarRecurrenceException.override_event_id.in_(event_ids),
            )
        )
    )
    rows = list(
        session.scalars(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.household_id == household_id,
                CalendarRecurrenceException.event_id.in_(event_ids | parent_ids),
            )
        )
    )
    if len(rows) > _MAX_EXCEPTIONS:
        _invalid("Stored Calendar recurrence exceeds the supported limit.")
    for exception in rows:
        by_root[exception.event_id].append(exception)
    return by_root


def _local_start(event: CalendarEvent) -> datetime:
    try:
        value = datetime.fromisoformat(event.start_local)
    except (TypeError, ValueError):
        _invalid("Stored Calendar event time is invalid.")
    if value.tzinfo is not None:
        _invalid("Stored Calendar event time is invalid.")
    return value


def _stored_dates(raw: dict[str, object], name: str) -> set[date]:
    values = raw.get(name, [])
    if not isinstance(values, list) or len(values) > 500:
        _invalid("Stored Calendar recurrence is invalid.")
    result: set[date] = set()
    for value in values:
        if not isinstance(value, str):
            _invalid("Stored Calendar recurrence is invalid.")
        try:
            parsed = date.fromisoformat(value)
        except ValueError:
            _invalid("Stored Calendar recurrence is invalid.")
        if parsed in result:
            _invalid("Stored Calendar recurrence is invalid.")
        result.add(parsed)
    return result


def _recurrence(event: CalendarEvent) -> tuple[RecurrenceSchedule, set[date], set[date]]:
    try:
        raw = json.loads(event.recurrence_json or "")
        if not isinstance(raw, dict):
            raise ScheduleError("Recurrence JSON must be an object.")
        rule = parse_recurrence_rule(raw)
        if rule is None:
            raise ScheduleError("Recurrence rule is required.")
        start = _local_start(event)
        excluded = _stored_dates(raw, "excluded_dates")
        additional = _stored_dates(raw, "additional_dates")
        if excluded & additional:
            raise ScheduleError("Recurrence dates cannot be excluded and added.")
        duration = _aware(event.end_utc) - _aware(event.start_utc)
        all_day_days = None
        if event.all_day:
            all_day_days = max(1, (date.fromisoformat(event.end_local) - start.date()).days)
        fold = 1 if (
            event.start_offset_choice == "later"
            or raw.get("ambiguous_time") == "later"
        ) else 0
        schedule = RecurrenceSchedule(
            start, duration, event.timezone, rule, fold, all_day_days
        )
    except (TypeError, ValueError, json.JSONDecodeError, ScheduleError):
        _invalid("Stored Calendar recurrence is invalid.")
    return schedule, excluded, additional


def _interval_after(
    event: CalendarEvent,
    *,
    occurrence_day: date,
    intervals: list[_UsageInterval],
    now: datetime,
) -> bool:
    source_day = _local_start(event).date()
    shift = occurrence_day - source_day
    for interval in intervals:
        try:
            local_end = datetime.fromisoformat(interval.end_local)
            fold = {"earlier": 0, "later": 1}.get(interval.offset_choice)
            end = resolve_local_time(
                local_end + shift, interval.timezone, fold=fold, recurring=True
            )
        except (TypeError, ValueError, ScheduleError):
            _invalid("Stored Calendar reservation is invalid.")
        if end is not None and end.astimezone(UTC) > now:
            return True
    return False


def _effective_use(
    event: CalendarEvent,
    *,
    occurrence_day: date,
    intervals: dict[str, list[_UsageInterval]],
    now: datetime,
) -> bool:
    return _active(event) and _interval_after(
        event,
        occurrence_day=occurrence_day,
        intervals=intervals.get(event.id, []),
        now=now,
    )


def _resolves(schedule: RecurrenceSchedule, candidate: datetime) -> bool:
    try:
        return resolve_local_time(
            candidate, schedule.zone, fold=schedule.fold, recurring=True
        ) is not None
    except ScheduleError:
        _invalid("Stored Calendar recurrence is invalid.")


def _ordinal_date(year: int, month: int, ordinal: int, weekday: int) -> date | None:
    matches = [week[weekday] for week in calendar.monthcalendar(year, month) if week[weekday]]
    index = -1 if ordinal == -1 else ordinal - 1
    return None if not matches or index >= len(matches) else date(year, month, matches[index])


def _monthly_candidates(schedule: RecurrenceSchedule, step: int) -> tuple[datetime, ...]:
    rule = schedule.rule
    assert rule is not None
    absolute = schedule.start_local.year * 12 + schedule.start_local.month - 1
    absolute += step * rule.interval
    year, month_index = divmod(absolute, 12)
    month = month_index + 1
    days_in_month = calendar.monthrange(year, month)[1]
    if rule.last_day:
        days = (days_in_month,)
    elif rule.ordinal_weekday is not None:
        selected = _ordinal_date(year, month, *rule.ordinal_weekday)
        days = () if selected is None else (selected.day,)
    else:
        requested = rule.month_days or (schedule.start_local.day,)
        days = tuple(
            days_in_month if day > days_in_month and rule.short_month_last_day else day
            for day in requested
            if day <= days_in_month or rule.short_month_last_day
        )
    return tuple(
        schedule.start_local.replace(year=year, month=month, day=day)
        for day in sorted(set(days))
    )


def _yearly_candidates(schedule: RecurrenceSchedule, step: int) -> tuple[datetime, ...]:
    rule = schedule.rule
    assert rule is not None
    year = schedule.start_local.year + step * rule.interval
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
        for requested_day in requested:
            selected_month, selected_day = month, requested_day
            if requested_day > days_in_month:
                if month == 2 and requested_day == 29 and rule.february_29_alternative == "FEB_28":
                    selected_day = 28
                elif month == 2 and requested_day == 29 and rule.february_29_alternative == "MAR_1":
                    selected_month, selected_day = 3, 1
                elif rule.short_month_last_day:
                    selected_day = days_in_month
                else:
                    continue
            values.append(schedule.start_local.replace(
                year=year, month=selected_month, day=selected_day
            )
            )
    return tuple(sorted(set(values)))


def _iter_candidates(schedule: RecurrenceSchedule) -> Iterator[datetime]:
    rule = schedule.rule
    assert rule is not None
    if rule.frequency is RecurrenceFrequency.DAILY:
        if rule.weekdays:
            reachable: set[int] = set()
            weekday = schedule.start_local.weekday()
            while weekday not in reachable:
                reachable.add(weekday)
                weekday = (weekday + rule.interval) % 7
            if reachable.isdisjoint(rule.weekdays):
                return
        cursor = schedule.start_local
        for _ in range(MAX_SCAN_STEPS):
            if not rule.weekdays or cursor.weekday() in rule.weekdays:
                yield cursor
            cursor += timedelta(days=rule.interval)
    elif rule.frequency is RecurrenceFrequency.WEEKLY:
        weekdays = rule.weekdays or (schedule.start_local.weekday(),)
        week_start = schedule.start_local.date() - timedelta(days=schedule.start_local.weekday())
        for _ in range(MAX_SCAN_STEPS):
            for weekday in weekdays:
                selected = datetime.combine(
                    week_start + timedelta(days=weekday), schedule.start_local.time()
                )
                if selected >= schedule.start_local:
                    yield selected
            week_start += timedelta(weeks=rule.interval)
    elif rule.frequency is RecurrenceFrequency.MONTHLY:
        cycle_steps = 4_800 // gcd(rule.interval, 4_800)
        found = False
        for step in range(MAX_SCAN_STEPS):
            selected_values = _monthly_candidates(schedule, step)
            found = found or bool(selected_values)
            for selected in selected_values:
                if selected >= schedule.start_local:
                    yield selected
            if step + 1 == cycle_steps and not found:
                return
    else:
        cycle_steps = 400 // gcd(rule.interval, 400)
        found = False
        for step in range(MAX_SCAN_STEPS):
            selected_values = _yearly_candidates(schedule, step)
            found = found or bool(selected_values)
            for selected in selected_values:
                if selected >= schedule.start_local:
                    yield selected
            if step + 1 == cycle_steps and not found:
                return
    raise ScheduleError("Recurrence scan exceeded its hard limit.")


def _series_has_use(
    root: CalendarEvent,
    *,
    exceptions: list[CalendarRecurrenceException],
    events: dict[str, CalendarEvent],
    intervals: dict[str, list[_UsageInterval]],
    now: datetime,
    scan_budget: list[int],
) -> bool:
    schedule, excluded, additional = _recurrence(root)
    exception_by_key = {item.original_occurrence_key: item for item in exceptions}
    if len(exception_by_key) != len(exceptions):
        _invalid("Stored Calendar recurrence is invalid.")
    seen_keys: set[str] = set()
    seen_override_keys: set[str] = set()
    valid_count = 0
    rule = schedule.rule
    assert rule is not None
    try:
        candidates = _iter_candidates(schedule)
        for candidate in candidates:
            scan_budget[0] -= 1
            if scan_budget[0] < 0:
                _invalid("Stored Calendar recurrence exceeds the supported limit.")
            if rule.until is not None and candidate.date() > rule.until:
                break
            if rule.count is not None and valid_count >= rule.count:
                break
            if not _resolves(schedule, candidate):
                continue
            valid_count += 1
            key = candidate.isoformat(timespec="minutes")
            seen_keys.add(key)
            exception = exception_by_key.get(key)
            if exception is not None:
                if exception.action == "cancel":
                    continue
                if exception.action != "override" or exception.override_event_id is None:
                    _invalid("Stored Calendar recurrence is invalid.")
                seen_override_keys.add(key)
                override = events.get(exception.override_event_id)
                if override is None or not _active(override):
                    continue
                if _effective_use(
                    override,
                    occurrence_day=_local_start(override).date(),
                    intervals=intervals,
                    now=now,
                ):
                    return True
                continue
            if candidate.date() in excluded:
                continue
            if _effective_use(
                root,
                occurrence_day=candidate.date(),
                intervals=intervals,
                now=now,
            ):
                return True
    except (OverflowError, ValueError, ScheduleError):
        _invalid("Stored Calendar recurrence is invalid.")

    for extra_day in sorted(additional):
        candidate = datetime.combine(extra_day, schedule.start_local.time())
        key = candidate.isoformat(timespec="minutes")
        if key in seen_keys or not _resolves(schedule, candidate):
            continue
        exception = exception_by_key.get(key)
        if exception is not None and exception.action == "cancel":
            continue
        if exception is not None and exception.action == "override":
            seen_override_keys.add(key)
            override = events.get(exception.override_event_id or "")
            if override is not None and _effective_use(
                override,
                occurrence_day=_local_start(override).date(),
                intervals=intervals,
                now=now,
            ):
                return True
            continue
        if _effective_use(
            root,
            occurrence_day=extra_day,
            intervals=intervals,
            now=now,
        ):
            return True
    missing_overrides = {
        item.original_occurrence_key
        for item in exceptions
        if item.action == "override" and item.original_occurrence_key not in seen_override_keys
    }
    if missing_overrides:
        _invalid("Stored Calendar recurrence is invalid.")
    return False


def require_resource_not_in_use(
    session: Session, *, row: CalendarResource, now: datetime | None = None
) -> None:
    """Reject retirement while any active occurrence still uses the resource."""

    current = _aware(now or datetime.now(UTC))
    all_events = list(session.scalars(
        select(CalendarEvent).where(CalendarEvent.household_id == row.household_id)
    ))
    if not all_events:
        return
    events = {event.id: event for event in all_events}
    intervals = _load_intervals(session, row=row, event_ids=set(events))
    if not intervals:
        return
    exceptions = _load_exceptions(
        session, household_id=row.household_id, event_ids=set(intervals)
    )
    override_ids = {
        item.override_event_id
        for values in exceptions.values()
        for item in values
        if item.override_event_id is not None
    }
    roots = [
        event
        for event in all_events
        if event.id not in override_ids
        and _active(event)
        and (
            event.id in intervals
            or any(
                item.override_event_id in intervals
                for item in exceptions.get(event.id, [])
            )
        )
    ]
    if len(roots) > _MAX_RELEVANT_EVENTS:
        _invalid("Stored Calendar resource usage exceeds the supported limit.")
    scan_budget = [MAX_SCAN_STEPS]
    for event in roots:
        if event.recurrence_json is None:
            in_use = _effective_use(
                event,
                occurrence_day=_local_start(event).date(),
                intervals=intervals,
                now=current,
            )
        else:
            in_use = _series_has_use(
                event,
                exceptions=exceptions.get(event.id, []),
                events=events,
                intervals=intervals,
                now=current,
                scan_budget=scan_budget,
            )
        if in_use:
            fail(
                "resource_in_use",
                "Calendar resource has a current or future reservation.",
                409,
            )


__all__ = ["require_resource_not_in_use"]
