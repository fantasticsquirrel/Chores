"""Validated recurrence rule contracts and transport parsing."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from enum import Enum
from typing import Mapping

from app.services.calendar.schedule import ScheduleError, get_zone


MAX_RULE_COUNT = 10_000


class RecurrenceFrequency(str, Enum):
    DAILY = "DAILY"
    WEEKLY = "WEEKLY"
    MONTHLY = "MONTHLY"
    YEARLY = "YEARLY"


WEEKDAY_CODES = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}


@dataclass(frozen=True, slots=True)
class RecurrenceRule:
    frequency: RecurrenceFrequency
    interval: int = 1
    weekdays: tuple[int, ...] = ()
    month_day: int | None = None
    month_days: tuple[int, ...] = ()
    ordinal_weekday: tuple[int, int] | None = None
    last_day: bool = False
    short_month_last_day: bool = False
    months: tuple[int, ...] = ()
    count: int | None = None
    until: date | None = None
    february_29_alternative: str = "SKIP"

    def __post_init__(self) -> None:
        if not 1 <= self.interval <= 366:
            raise ScheduleError("Recurrence interval must be between 1 and 366.")
        if self.count is not None and not 1 <= self.count <= MAX_RULE_COUNT:
            raise ScheduleError("Recurrence count is outside the supported limit.")
        if self.count is not None and self.until is not None:
            raise ScheduleError("Recurrence cannot use both count and until.")
        if any(day < 0 or day > 6 for day in self.weekdays) or len(set(self.weekdays)) != len(self.weekdays):
            raise ScheduleError("Recurrence weekdays must be unique values from 0 through 6.")
        if self.month_day is not None and not 1 <= self.month_day <= 31:
            raise ScheduleError("Month day must be between 1 and 31.")
        normalized_month_days = self.month_days or ((self.month_day,) if self.month_day is not None else ())
        if any(day < 1 or day > 31 for day in normalized_month_days) or len(set(normalized_month_days)) != len(normalized_month_days):
            raise ScheduleError("Month days must be unique values from 1 through 31.")
        object.__setattr__(self, "month_days", tuple(sorted(normalized_month_days)))
        if self.month_day is None and len(normalized_month_days) == 1:
            object.__setattr__(self, "month_day", normalized_month_days[0])
        if any(month < 1 or month > 12 for month in self.months) or len(set(self.months)) != len(self.months):
            raise ScheduleError("Months must be unique values from 1 through 12.")
        if self.ordinal_weekday is not None:
            ordinal, weekday = self.ordinal_weekday
            if ordinal not in (-1, 1, 2, 3, 4, 5) or weekday not in range(7):
                raise ScheduleError("Ordinal weekday is invalid.")
        selector_count = sum((bool(normalized_month_days), self.ordinal_weekday is not None, self.last_day))
        if selector_count > 1:
            raise ScheduleError("Monthly recurrence selectors are contradictory.")
        if (self.ordinal_weekday is not None or self.last_day) and self.frequency not in (
            RecurrenceFrequency.MONTHLY, RecurrenceFrequency.YEARLY
        ):
            raise ScheduleError("Calendar-position selectors require monthly or yearly recurrence.")
        if normalized_month_days and self.frequency not in (
            RecurrenceFrequency.MONTHLY,
            RecurrenceFrequency.YEARLY,
        ):
            raise ScheduleError("Month-date selectors require monthly or yearly recurrence.")
        if self.weekdays and self.frequency not in (RecurrenceFrequency.DAILY, RecurrenceFrequency.WEEKLY):
            raise ScheduleError("Weekday selection requires daily or weekly recurrence.")
        if self.months and self.frequency is not RecurrenceFrequency.YEARLY:
            raise ScheduleError("Month selection requires yearly recurrence.")
        if self.february_29_alternative not in {"SKIP", "FEB_28", "MAR_1"}:
            raise ScheduleError("Leap-day alternative is invalid.")


@dataclass(frozen=True, slots=True)
class RecurrenceSchedule:
    start_local: datetime
    duration: timedelta
    zone: str
    rule: RecurrenceRule | None = None
    fold: int | None = None
    all_day_days: int | None = None

    def __post_init__(self) -> None:
        if self.start_local.tzinfo is not None:
            raise ScheduleError("Recurrence local start must not include a timezone.")
        if self.duration <= timedelta(0):
            raise ScheduleError("Recurrence duration must be positive.")
        if self.all_day_days is not None and not 1 <= self.all_day_days <= 366:
            raise ScheduleError("All-day duration is outside the supported limit.")
        get_zone(self.zone)


@dataclass(frozen=True, slots=True)
class OccurrenceException:
    original_start_local: datetime
    cancelled: bool = False
    moved_start_local: datetime | None = None
    duration: timedelta | None = None
    fold: int | None = None

    def __post_init__(self) -> None:
        if self.original_start_local.tzinfo is not None or (
            self.moved_start_local is not None and self.moved_start_local.tzinfo is not None
        ):
            raise ScheduleError("Exception local times must not include a timezone.")
        if self.cancelled and self.moved_start_local is not None:
            raise ScheduleError("A recurrence exception cannot be cancelled and moved.")
        if self.duration is not None and self.duration <= timedelta(0):
            raise ScheduleError("Exception duration must be positive.")


@dataclass(frozen=True, slots=True)
class ScheduleOccurrence:
    original_start_local: datetime
    start_local: datetime
    start_utc: datetime
    end_utc: datetime
    moved: bool = False


def _parse_until(value: object) -> date | None:
    if value in (None, ""):
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    text = str(value).strip()
    if len(text) == 8 and text.isdigit():
        return datetime.strptime(text, "%Y%m%d").date()
    return date.fromisoformat(text[:10])


def _parse_byday(value: object) -> tuple[tuple[int, ...], tuple[int, int] | None]:
    if value in (None, "", (), []):
        return (), None
    parts = value if isinstance(value, (list, tuple)) else str(value).split(",")
    weekdays: list[int] = []
    ordinal: tuple[int, int] | None = None
    for raw in parts:
        token = str(raw).strip().upper()
        code = token[-2:]
        if code not in WEEKDAY_CODES:
            raise ScheduleError("Unsupported BYDAY value.")
        prefix = token[:-2]
        if prefix:
            if ordinal is not None or weekdays:
                raise ScheduleError("Mixed ordinal and plain BYDAY values are unsupported.")
            ordinal = (int(prefix), WEEKDAY_CODES[code])
        else:
            if ordinal is not None:
                raise ScheduleError("Mixed ordinal and plain BYDAY values are unsupported.")
            weekdays.append(WEEKDAY_CODES[code])
    return tuple(sorted(set(weekdays))), ordinal


def parse_recurrence_rule(value: object) -> RecurrenceRule | None:
    if value in (None, ""):
        return None
    if isinstance(value, RecurrenceRule):
        return value
    raw: Mapping[str, object]
    if isinstance(value, Mapping):
        raw = {str(key).upper(): item for key, item in value.items()}
    elif isinstance(value, str):
        text = value.strip()
        if text.startswith("{"):
            loaded = json.loads(text)
            if not isinstance(loaded, dict):
                raise ScheduleError("Recurrence JSON must be an object.")
            raw = {str(key).upper(): item for key, item in loaded.items()}
        else:
            if text.upper().startswith("RRULE:"):
                text = text[6:]
            pairs: dict[str, object] = {}
            for part in text.split(";"):
                if not part or "=" not in part:
                    raise ScheduleError("Malformed recurrence rule.")
                key, item = part.split("=", 1)
                key = key.strip().upper()
                if key in pairs:
                    raise ScheduleError("Duplicate recurrence rule field.")
                pairs[key] = item.strip()
            raw = pairs
    else:
        raise ScheduleError("Unsupported recurrence rule value.")

    allowed = {
        "FREQ", "FREQUENCY", "INTERVAL", "BYDAY", "WEEKDAYS", "BYMONTHDAY",
        "MONTH_DAY", "MONTH_DAYS", "ORDINAL_WEEKDAY", "LAST_DAY", "MONTHS", "COUNT", "UNTIL", "END",
        "FEBRUARY_29_ALTERNATIVE",
        "NONEXISTENT_TIME", "AMBIGUOUS_TIME", "SHORT_MONTH", "LEAP_DAY",
        "EXCLUDED_DATES", "ADDITIONAL_DATES",
    }
    if set(raw) - allowed:
        raise ScheduleError("Recurrence rule contains unsupported fields.")
    frequency_value = raw.get("FREQ", raw.get("FREQUENCY"))
    if frequency_value is None:
        raise ScheduleError("Recurrence frequency is required.")
    try:
        frequency = RecurrenceFrequency(str(frequency_value).upper())
    except ValueError as exc:
        raise ScheduleError("Unsupported recurrence frequency.") from exc
    weekdays, byday_ordinal = _parse_byday(raw.get("BYDAY", raw.get("WEEKDAYS")))
    explicit_ordinal = raw.get("ORDINAL_WEEKDAY")
    ordinal = byday_ordinal
    if explicit_ordinal is not None:
        if ordinal is not None:
            raise ScheduleError("Duplicate ordinal weekday selector.")
        if isinstance(explicit_ordinal, Mapping):
            weekday_value = explicit_ordinal.get("weekday")
            weekday = WEEKDAY_CODES.get(str(weekday_value).upper(), weekday_value)
            ordinal = (int(explicit_ordinal.get("ordinal", 0)), int(weekday))
        elif isinstance(explicit_ordinal, (list, tuple)) and len(explicit_ordinal) == 2:
            ordinal = (int(explicit_ordinal[0]), int(explicit_ordinal[1]))
        else:
            raise ScheduleError("Ordinal weekday must contain ordinal and weekday.")
    month_day_raw = raw.get("BYMONTHDAY", raw.get("MONTH_DAYS", raw.get("MONTH_DAY")))
    if isinstance(month_day_raw, (list, tuple)):
        month_days = tuple(int(item) for item in month_day_raw)
    elif month_day_raw in (None, ""):
        month_days = ()
    else:
        month_days = tuple(int(item) for item in str(month_day_raw).split(","))
    short_month = str(raw.get("SHORT_MONTH", "skip")).lower()
    last_day_raw = raw.get("LAST_DAY", False)
    end = raw.get("END")
    count_raw = raw.get("COUNT")
    until_raw = raw.get("UNTIL")
    if isinstance(end, Mapping):
        kind = str(end.get("kind", "never"))
        if kind == "after_count":
            count_raw = end.get("count")
        elif kind == "on_date":
            until_raw = end.get("date")
        elif kind != "never":
            raise ScheduleError("Unsupported recurrence end kind.")
    months_raw = raw.get("MONTHS", ())
    if isinstance(months_raw, (list, tuple)):
        months = tuple(int(item) for item in months_raw)
    elif months_raw in (None, ""):
        months = ()
    else:
        months = tuple(int(item) for item in str(months_raw).split(","))
    leap_value = str(raw.get("LEAP_DAY", raw.get("FEBRUARY_29_ALTERNATIVE", "SKIP"))).upper()
    leap_value = {"LEAP_YEARS_ONLY": "SKIP", "FEB_28": "FEB_28", "MAR_1": "MAR_1"}.get(leap_value, leap_value)
    return RecurrenceRule(
        frequency=frequency,
        interval=int(raw.get("INTERVAL", 1)),
        weekdays=weekdays,
        month_day=month_days[0] if len(month_days) == 1 else None,
        month_days=month_days,
        ordinal_weekday=ordinal,
        last_day=str(last_day_raw).lower() in {"1", "true", "yes"} if not isinstance(last_day_raw, bool) else last_day_raw,
        short_month_last_day=short_month == "last_day",
        months=months,
        count=int(count_raw) if count_raw not in (None, "") else None,
        until=_parse_until(until_raw),
        february_29_alternative=leap_value,
    )


__all__ = [
    "MAX_RULE_COUNT",
    "OccurrenceException",
    "RecurrenceFrequency",
    "RecurrenceRule",
    "RecurrenceSchedule",
    "ScheduleOccurrence",
    "parse_recurrence_rule",
]
