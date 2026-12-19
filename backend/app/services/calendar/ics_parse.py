from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import re
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from icalendar import Calendar

from app.services.calendar.access import fail
from app.services.calendar.ics_types import ParsedIcs
from app.services.calendar.schedule import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    resolve_local_time,
)


MAX_ICS_BYTES = 2 * 1024 * 1024
MAX_ICS_COMPONENTS = 1000
MAX_DESCRIPTION = 20_000
_WEEKDAY = re.compile(r"^(?:(-1|[1-4]))?(MO|TU|WE|TH|FR|SA|SU)$")


def _text(component: Any, key: str, *, maximum: int, required: bool = False) -> str | None:
    value = component.get(key)
    if value is None:
        if required:
            raise ValueError(f"{key} is required.")
        return None
    result = str(value).strip()
    if required and not result:
        raise ValueError(f"{key} is required.")
    if len(result) > maximum or any(ord(char) == 0 for char in result):
        raise ValueError(f"{key} is too long or invalid.")
    return result


def _properties(value: Any) -> list[Any]:
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def _date_values(component: Any, key: str) -> list[date]:
    result: list[date] = []
    for prop in _properties(component.get(key)):
        for wrapped in getattr(prop, "dts", ()):  # EXDATE/RDATE value lists
            value = wrapped.dt
            result.append(value if isinstance(value, date) and not isinstance(value, datetime) else value.date())
    return result


def _zone_name(prop: Any, default_timezone: str) -> tuple[str, str | None]:
    tzid = str(getattr(prop, "params", {}).get("TZID", "")).strip()
    if tzid:
        if len(tzid) > 255 or any(ord(char) == 0 for char in tzid):
            raise ValueError("TZID is too long or invalid.")
        try:
            ZoneInfo(tzid)
            return tzid, None
        except ZoneInfoNotFoundError:
            return default_timezone, tzid
    value = prop.dt
    if isinstance(value, datetime) and value.tzinfo is not None:
        key = getattr(value.tzinfo, "key", None)
        if key:
            try:
                ZoneInfo(key)
                return key, None
            except ZoneInfoNotFoundError:
                pass
        return "UTC", None
    return default_timezone, None


def _local_datetime(value: datetime, timezone: str) -> datetime:
    if value.tzinfo is not None:
        return value.astimezone(ZoneInfo(timezone)).replace(tzinfo=None)
    return value.replace(tzinfo=None)


def _offset_choice(
    original: datetime,
    local: datetime,
    timezone: str,
    warnings: list[str],
    label: str,
) -> str | None:
    try:
        resolve_local_time(local, timezone)
    except AmbiguousLocalTimeError as exc:
        choice = "earlier"
        if original.tzinfo is not None:
            source_utc = original.astimezone(UTC)
            if source_utc == exc.alternatives[1].astimezone(UTC):
                choice = "later"
        warnings.append(f"Ambiguous {label} uses the {choice} time-zone offset from the file.")
        return choice
    except NonexistentLocalTimeError as exc:
        raise ValueError(f"{label.capitalize()} is not a real local time in {timezone}.") from exc
    return None


def _event_time(
    component: Any, default_timezone: str
) -> tuple[dict[str, Any], str | None, str | None, list[str]]:
    start_prop = component.get("DTSTART")
    if start_prop is None:
        raise ValueError("DTSTART is required.")
    start = start_prop.dt
    timezone, unknown_tzid = _zone_name(start_prop, default_timezone)
    source_tzid = str(getattr(start_prop, "params", {}).get("TZID", "")).strip() or None
    warnings: list[str] = []
    if unknown_tzid:
        warnings.append(f"Choose a time zone for unknown TZID {unknown_tzid}.")
    end_prop = component.get("DTEND")
    duration_prop = component.get("DURATION")
    if end_prop is not None and duration_prop is not None:
        raise ValueError("Use DTEND or DURATION, not both.")
    if isinstance(start, datetime):
        local_start = _local_datetime(start, timezone)
        start_choice = _offset_choice(
            start, local_start, timezone, warnings, "start time"
        )
        if end_prop is not None:
            end = end_prop.dt
            if not isinstance(end, datetime):
                raise ValueError("Timed DTSTART requires timed DTEND.")
            local_end = _local_datetime(end, timezone)
        elif duration_prop is not None:
            duration = duration_prop.dt
            if not isinstance(duration, timedelta):
                raise ValueError("DURATION is invalid.")
            local_end = local_start + duration
            end = local_end
        else:
            raise ValueError("Timed events require DTEND or DURATION.")
        if local_end <= local_start or local_end - local_start > timedelta(days=366):
            raise ValueError("Event duration must be positive and no longer than 366 days.")
        end_choice = _offset_choice(end, local_end, timezone, warnings, "end time")
        event_time = {
                "all_day": False,
                "start": local_start.isoformat(timespec="seconds"),
                "end": local_end.isoformat(timespec="seconds"),
                "timezone": timezone,
            }
        if start_choice is not None:
            event_time["start_offset_choice"] = start_choice
        if end_choice is not None:
            event_time["end_offset_choice"] = end_choice
        return (
            event_time,
            source_tzid,
            unknown_tzid,
            warnings,
        )
    if not isinstance(start, date):
        raise ValueError("DTSTART has an unsupported value type.")
    if end_prop is None:
        end = start + timedelta(days=1)
    else:
        end = end_prop.dt
        if isinstance(end, datetime) or not isinstance(end, date):
            raise ValueError("All-day DTSTART requires date-only DTEND.")
    if end <= start or end - start > timedelta(days=366):
        raise ValueError("All-day end must be exclusive and no more than 366 days later.")
    return (
        {"all_day": True, "start": start.isoformat(), "end": end.isoformat(), "timezone": timezone},
        source_tzid,
        unknown_tzid,
        warnings,
    )


def _one(rule: Any, key: str, default: Any = None) -> Any:
    values = rule.get(key)
    if not values:
        return default
    if len(values) != 1:
        raise ValueError(f"RRULE {key} must have one value.")
    return values[0]


def _recurrence(component: Any, time: dict[str, Any]) -> dict[str, Any] | None:
    rule = component.get("RRULE")
    exdates = _date_values(component, "EXDATE")
    rdates = _date_values(component, "RDATE")
    if len(exdates) + len(rdates) > 500:
        raise ValueError("Recurrence exception limit exceeded.")
    if rule is None:
        if exdates or rdates:
            raise ValueError("EXDATE and RDATE require RRULE.")
        return None
    allowed = {"FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "COUNT", "UNTIL", "WKST"}
    if set(rule) - allowed:
        raise ValueError("RRULE contains unsupported selectors.")
    frequency = str(_one(rule, "FREQ", "")).lower()
    if frequency not in {"daily", "weekly", "monthly", "yearly"}:
        raise ValueError("RRULE frequency is unsupported.")
    interval = int(_one(rule, "INTERVAL", 1))
    if not 1 <= interval <= 365:
        raise ValueError("RRULE interval is outside the supported range.")
    weekdays: list[str] = []
    ordinal = None
    for raw in rule.get("BYDAY", []):
        match = _WEEKDAY.fullmatch(str(raw).upper())
        if not match:
            raise ValueError("RRULE BYDAY is unsupported.")
        if match.group(1):
            if ordinal is not None or len(rule.get("BYDAY", [])) != 1:
                raise ValueError("Only one ordinal weekday is supported.")
            ordinal = {"ordinal": int(match.group(1)), "weekday": match.group(2)}
        else:
            weekdays.append(match.group(2))
    month_days = [int(value) for value in rule.get("BYMONTHDAY", [])]
    if any(value < 1 or value > 31 for value in month_days):
        raise ValueError("Negative or invalid month days are unsupported.")
    months = [int(value) for value in rule.get("BYMONTH", [])]
    if any(value < 1 or value > 12 for value in months):
        raise ValueError("RRULE month is invalid.")
    count = _one(rule, "COUNT")
    until = _one(rule, "UNTIL")
    if count is not None and until is not None:
        raise ValueError("RRULE cannot use both COUNT and UNTIL.")
    if count is not None:
        count = int(count)
        if not 1 <= count <= 10_000:
            raise ValueError("RRULE COUNT is outside the supported range.")
        end = {"kind": "after_count", "count": count}
    elif until is not None:
        if isinstance(until, datetime):
            until_date = (
                until.astimezone(ZoneInfo(time["timezone"])).date()
                if until.tzinfo is not None
                else until.date()
            )
        else:
            until_date = until
        end = {"kind": "on_date", "date": until_date.isoformat()}
    else:
        end = {"kind": "never"}
    return {
        "frequency": frequency,
        "interval": interval,
        "weekdays": weekdays,
        "month_days": month_days,
        "ordinal_weekday": ordinal,
        "months": months,
        "end": end,
        "nonexistent_time": "skip",
        "ambiguous_time": "earlier",
        "short_month": "skip",
        "leap_day": "leap_years_only",
        "excluded_dates": sorted({value.isoformat() for value in exdates}),
        "additional_dates": sorted({value.isoformat() for value in rdates}),
    }


def _ignored_warnings(component: Any) -> list[str]:
    warnings: list[str] = []
    if component.get("ATTENDEE") is not None or component.get("ORGANIZER") is not None:
        warnings.append("Attendees and organizers were ignored.")
    if component.get("URL") is not None or component.get("ATTACH") is not None:
        warnings.append("Links and attachments were ignored and were not fetched.")
    if any(getattr(child, "name", "") == "VALARM" for child in component.subcomponents):
        warnings.append("Alarms were ignored.")
    return warnings


def _exception_date(component: Any, timezone: str) -> date:
    prop = component.get("RECURRENCE-ID")
    if prop is None:
        raise ValueError("RECURRENCE-ID is required.")
    value = prop.dt
    if isinstance(value, datetime):
        return _local_datetime(value, timezone).date()
    if isinstance(value, date):
        return value
    raise ValueError("RECURRENCE-ID is invalid.")


def parse_ics(payload: bytes, *, default_timezone: str) -> ParsedIcs:
    if len(payload) > MAX_ICS_BYTES:
        fail("file_too_large", "iCalendar files may be at most 2 MiB.", 422)
    try:
        ZoneInfo(default_timezone)
    except ZoneInfoNotFoundError:
        fail("validation_error", "Use a recognized IANA time zone.", 422)
    if payload.upper().count(b"BEGIN:VEVENT") > MAX_ICS_COMPONENTS:
        fail("import_too_large", "iCalendar imports may contain at most 1,000 events.", 422)
    try:
        calendar = Calendar.from_ical(payload)
    except Exception:
        fail("unsupported_ics", "The iCalendar file is malformed or unsupported.", 422)
    method = str(calendar.get("METHOD", "")).upper()
    if method and method not in {"PUBLISH"}:
        fail("unsupported_ics", "Calendar invitations are not supported.", 422)
    components = list(calendar.walk("VEVENT"))
    if len(components) > MAX_ICS_COMPONENTS:
        fail("import_too_large", "iCalendar imports may contain at most 1,000 events.", 422)
    roots: list[tuple[int, Any]] = []
    exceptions: dict[str, list[tuple[int, Any]]] = {}
    skipped: list[dict[str, Any]] = []
    for index, component in enumerate(components, 1):
        try:
            uid = _text(component, "UID", maximum=255, required=True)
        except ValueError as exc:
            skipped.append({"component_index": index, "reason": str(exc)})
            continue
        if component.get("RECURRENCE-ID") is None:
            roots.append((index, component))
        else:
            exceptions.setdefault(uid or "", []).append((index, component))
    items: list[dict[str, Any]] = []
    choices: dict[str, set[str]] = {}
    root_uids: set[str] = set()
    for index, component in roots:
        try:
            uid = _text(component, "UID", maximum=255, required=True) or ""
            if uid in root_uids:
                raise ValueError("Duplicate root UID in one file.")
            root_uids.add(uid)
            title = _text(component, "SUMMARY", maximum=300, required=True) or ""
            event_time, source_tzid, unknown_tzid, warnings = _event_time(
                component, default_timezone
            )
            recurrence = _recurrence(component, event_time)
            attached = exceptions.pop(uid, [])
            exception_count = len(_date_values(component, "EXDATE")) + len(attached)
            for exception_index, exception in attached:
                if recurrence is not None and str(exception.get("STATUS", "")).upper() == "CANCELLED":
                    cancelled_date = _exception_date(exception, event_time["timezone"])
                    recurrence["excluded_dates"] = sorted(
                        set(recurrence["excluded_dates"]) | {cancelled_date.isoformat()}
                    )
                else:
                    skipped.append(
                        {
                            "component_index": exception_index,
                            "reason": "Moved recurrence exceptions are not supported.",
                        }
                    )
                    warnings.append("One moved recurrence exception will be skipped.")
            warnings.extend(_ignored_warnings(component))
            if unknown_tzid:
                choices.setdefault(unknown_tzid, set()).add(default_timezone)
            items.append(
                {
                    "id": f"component-{index}",
                    "component_index": index,
                    "source_uid": uid,
                    "title": title,
                    "description": _text(component, "DESCRIPTION", maximum=MAX_DESCRIPTION),
                    "place": _text(component, "LOCATION", maximum=500),
                    "time": event_time,
                    "source_tzid": source_tzid,
                    "recurrence": recurrence,
                    "exception_count": exception_count,
                    "unknown_tzid": unknown_tzid,
                    "duplicate": False,
                    "duplicate_event_id": None,
                    "conflict_count": 0,
                    "warnings": list(dict.fromkeys(warnings)),
                    "action": "create",
                }
            )
        except (TypeError, ValueError, OverflowError) as exc:
            skipped.append({"component_index": index, "reason": str(exc)})
    for orphaned in exceptions.values():
        for index, _ in orphaned:
            skipped.append({"component_index": index, "reason": "Recurrence exception has no root event."})
    if not items and not skipped:
        fail("unsupported_ics", "The iCalendar file contains no events.", 422)
    return ParsedIcs(
        items=items,
        skipped=sorted(skipped, key=lambda row: row["component_index"]),
        timezone_choices_required=[
            {"source_tzid": source, "candidates": sorted(candidates)}
            for source, candidates in sorted(choices.items())
        ],
    )
