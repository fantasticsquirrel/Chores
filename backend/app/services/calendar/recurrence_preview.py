"""Wire-format recurrence previews and bounded warning generation."""

from __future__ import annotations

import calendar
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

from app.services.calendar.recurrence_expansion import (
    add_months,
    event_value,
    expand_recurrence,
    iter_local_candidates,
    occurrence_key,
)
from app.services.calendar.recurrence_rules import (
    OccurrenceException,
    RecurrenceFrequency,
    RecurrenceRule,
    RecurrenceSchedule,
    parse_recurrence_rule,
)
from app.services.calendar.schedule import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    ScheduleError,
    ScheduleLimitError,
    get_zone,
    resolve_local_time,
)


def _transport_rule(rule: object) -> RecurrenceRule:
    value = rule.model_dump(mode="json") if hasattr(rule, "model_dump") else rule
    return parse_recurrence_rule(value)  # type: ignore[return-value]


def _preview_horizon(start_local: datetime, rule: RecurrenceRule) -> datetime:
    if rule.until is not None:
        return datetime.combine(rule.until + timedelta(days=1), start_local.time())
    target = min(rule.count or 100, 100)
    if rule.frequency is RecurrenceFrequency.DAILY:
        years = (rule.interval * target + 364) // 365 + 2
    elif rule.frequency is RecurrenceFrequency.WEEKLY:
        years = (rule.interval * target * 7 + 364) // 365 + 2
    elif rule.frequency is RecurrenceFrequency.MONTHLY:
        years = (rule.interval * target + 11) // 12 + 2
    else:
        years = rule.interval * target + 2
    years = min(years, 9999 - start_local.year)
    if years <= 0:
        raise ScheduleLimitError("Recurrence preview exceeds the supported calendar range.")
    try:
        return start_local.replace(year=min(9999, start_local.year + years))
    except ValueError:
        return start_local.replace(year=min(9999, start_local.year + years), day=28)


def _preview_warnings(
    schedule: RecurrenceSchedule,
    rule: RecurrenceRule,
    checked_local: datetime,
) -> list[dict[str, object]]:
    warnings: list[dict[str, object]] = []
    seen: set[tuple[str, date | None]] = set()

    def add(code: str, message: str, on_date: date | None = None) -> None:
        key = (code, on_date)
        if key not in seen:
            warnings.append({"code": code, "message": message, "date": on_date})
            seen.add(key)

    scans = 0
    for local_value in iter_local_candidates(schedule):
        if local_value > checked_local or scans >= 10_000:
            break
        scans += 1
        try:
            resolve_local_time(local_value, schedule.zone)
        except NonexistentLocalTimeError:
            add("nonexistent_time_skipped", "A local time skipped by the time-zone clock change was omitted.", local_value.date())
        except AmbiguousLocalTimeError:
            add("ambiguous_time_earlier", "An ambiguous local time uses the configured earlier offset.", local_value.date())

    if rule.frequency is RecurrenceFrequency.MONTHLY and rule.month_days and not rule.short_month_last_day:
        month_index = 0
        while True:
            year, month = add_months(
                schedule.start_local.year,
                schedule.start_local.month,
                month_index * rule.interval,
            )
            cursor = date(year, month, 1)
            if cursor > checked_local.date().replace(day=1):
                break
            last = calendar.monthrange(year, month)[1]
            if any(day > last for day in rule.month_days):
                add("short_month_skipped", "A date missing from a short month was omitted.", cursor)
            month_index += 1
    if (
        rule.frequency is RecurrenceFrequency.YEARLY
        and (rule.month_days or (schedule.start_local.day,)) == (29,)
        and (rule.months or (schedule.start_local.month,)) == (2,)
        and rule.february_29_alternative == "SKIP"
    ):
        for year in range(
            schedule.start_local.year,
            checked_local.year + 1,
            rule.interval,
        ):
            if not calendar.isleap(year):
                add("leap_day_skipped", "February 29 occurs only in leap years.", date(year, 2, 28))
    if scans >= 10_000:
        add("complexity_limit", "Preview stopped at the recurrence complexity limit.")
    return warnings


def preview_recurrence(time_value: object, rule_value: object, *, count: int = 5) -> dict[str, object]:
    """Build the wire recurrence preview with bounded local-calendar expansion."""

    if not 1 <= count <= 100:
        raise ScheduleLimitError("Preview count must be between 1 and 100.")
    rule = _transport_rule(rule_value)
    all_day = bool(event_value(time_value, "all_day", False))
    zone = str(event_value(time_value, "timezone"))
    if all_day:
        start_date = event_value(time_value, "start")
        end_date = event_value(time_value, "end")
        if not isinstance(start_date, date) or not isinstance(end_date, date):
            raise ScheduleError("All-day preview requires date bounds.")
        start_local = datetime.combine(start_date, datetime.min.time())
        duration = timedelta(days=(end_date - start_date).days)
        all_day_days = (end_date - start_date).days
        fold = 0
    else:
        start_local = datetime.fromisoformat(str(event_value(time_value, "start")))
        end_local = datetime.fromisoformat(str(event_value(time_value, "end")))
        duration = end_local - start_local
        all_day_days = None
        choice = event_value(time_value, "start_offset_choice") or event_value(rule_value, "ambiguous_time", "earlier")
        fold = 1 if choice == "later" else 0
    effective_count = count + len(event_value(rule_value, "excluded_dates", ()) or ())
    if rule.count is None:
        bounded_rule = replace(rule, count=effective_count, until=None)
    else:
        bounded_rule = replace(rule, count=min(rule.count, effective_count))
    schedule = RecurrenceSchedule(start_local, duration, zone, bounded_rule, fold, all_day_days)
    exceptions = tuple(
        OccurrenceException(datetime.combine(value, start_local.time()), cancelled=True)
        for value in (event_value(rule_value, "excluded_dates", ()) or ())
    )
    extras = tuple(
        datetime.combine(value, start_local.time())
        for value in (event_value(rule_value, "additional_dates", ()) or ())
    )
    checked_local = _preview_horizon(start_local, bounded_rule)
    try:
        resolved_start = resolve_local_time(start_local, zone, fold=fold)
        assert resolved_start is not None
        start_aware = resolved_start.astimezone(UTC)
    except NonexistentLocalTimeError as exc:
        start_aware = exc.alternative.astimezone(UTC)
    try:
        resolved_end = resolve_local_time(checked_local, zone, fold=0)
        assert resolved_end is not None
        end_aware = resolved_end.astimezone(UTC)
    except NonexistentLocalTimeError as exc:
        end_aware = exc.alternative.astimezone(UTC)
    occurrences = expand_recurrence(
        schedule,
        window_start=start_aware - timedelta(days=1),
        window_end=end_aware,
        exceptions=exceptions,
        extra_dates=extras,
        limit=2000,
    )[:count]
    zone_info = get_zone(zone)
    packed: list[dict[str, object]] = []
    for occurrence in occurrences:
        local_start_value = occurrence.start_utc.astimezone(zone_info)
        local_end_value = occurrence.end_utc.astimezone(zone_info)
        if all_day:
            start_wire = local_start_value.date().isoformat()
            end_wire = local_end_value.date().isoformat()
        else:
            start_wire = local_start_value.replace(tzinfo=None).isoformat(timespec="minutes")
            end_wire = local_end_value.replace(tzinfo=None).isoformat(timespec="minutes")
        end_exclusive = local_end_value.date()
        if not all_day and local_end_value.time() != datetime.min.time():
            end_exclusive += timedelta(days=1)
        packed.append(
            {
                "original_occurrence_key": occurrence_key(occurrence.original_start_local),
                "start": start_wire,
                "end": end_wire,
                "display_start_date": local_start_value.date(),
                "display_end_date_exclusive": end_exclusive,
            }
        )
    checked = occurrences[-1].start_local if occurrences else start_local
    return {
        "occurrences": packed,
        "warnings": _preview_warnings(schedule, bounded_rule, checked),
        "checked_through": checked.date(),
    }


__all__ = ["preview_recurrence"]
