from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import json
from types import SimpleNamespace

from app.models.calendar import CalendarEvent
from app.services.calendar.access import fail
from app.services.calendar.recurrence_expansion import iter_local_candidates
from app.services.calendar.recurrence_rules import parse_recurrence_rule
from app.services.calendar.schedule import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    expand_occurrences,
    get_zone,
    resolve_local_time,
)


def parse_original_occurrence(event: CalendarEvent, key: str | None) -> datetime:
    if not key:
        fail("validation_error", "An original occurrence key is required.", 422)
    try:
        local_value = datetime.fromisoformat(key)
    except ValueError:
        try:
            local_value = datetime.combine(date.fromisoformat(key[:10]), datetime.min.time())
        except ValueError:
            fail("validation_error", "Original occurrence key is invalid.", 422)
    if local_value.tzinfo is not None:
        fail("validation_error", "Occurrence keys use local time without an offset.", 422)
    return local_value


def original_occurrence_date(key: str | None) -> date:
    if not key:
        fail("validation_error", "An original occurrence key is required.", 422)
    try:
        return datetime.fromisoformat(key).date()
    except ValueError:
        try:
            return date.fromisoformat(key[:10])
        except ValueError:
            fail("validation_error", "Original occurrence key is invalid.", 422)


def canonical_occurrence_key(event: CalendarEvent, key: str | None) -> str:
    local_value = parse_original_occurrence(event, key)
    if event.recurrence_json is None:
        fail("validation_error", "This event does not repeat.", 422)
    zone = get_zone(event.timezone)
    anchor = local_value.replace(tzinfo=zone).astimezone(UTC)
    occurrences = expand_occurrences(
        event=SimpleNamespace(
            start_utc=event.start_utc.replace(tzinfo=event.start_utc.tzinfo or UTC),
            end_utc=event.end_utc.replace(tzinfo=event.end_utc.tzinfo or UTC),
            start_local=event.start_local,
            timezone=event.timezone,
            recurrence_json=event.recurrence_json,
            all_day=event.all_day,
            start_offset_choice=event.start_offset_choice,
        ),
        range_start=anchor - timedelta(days=2),
        range_end=anchor + timedelta(days=2),
        exceptions=(),
    )
    match = next(
        (row for row in occurrences if row.original_start_local == local_value),
        None,
    )
    if match is None:
        fail("not_found", "Event occurrence not found.", 404)
    return match.original_start_local.isoformat(timespec="minutes")


def canonical_single_occurrence_key(event: CalendarEvent, key: str | None) -> str:
    local_value = parse_original_occurrence(event, key)
    expected = (
        datetime.combine(date.fromisoformat(event.start_local), datetime.min.time())
        if event.all_day
        else datetime.fromisoformat(event.start_local)
    )
    if local_value != expected:
        fail("not_found", "Event occurrence not found.", 404)
    return expected.isoformat(timespec="minutes")


def occurrence_position(event: CalendarEvent, key: str) -> int:
    """Return a one-based valid rule position, excluding skipped DST gaps."""

    target = parse_original_occurrence(event, key)
    raw_rule = json.loads(event.recurrence_json or "null")
    rule = parse_recurrence_rule(raw_rule)
    if rule is None:
        fail("validation_error", "This event does not repeat.", 422)
    start_local = datetime.fromisoformat(event.start_local)
    schedule = type("ScheduleAnchor", (), {"start_local": start_local, "rule": rule})()
    valid_count = 0
    for candidate in iter_local_candidates(schedule):
        if rule.until is not None and candidate.date() > rule.until:
            break
        if rule.count is not None and valid_count >= rule.count:
            break
        try:
            resolve_local_time(candidate, event.timezone, fold=0)
        except NonexistentLocalTimeError:
            continue
        except AmbiguousLocalTimeError:
            pass
        valid_count += 1
        if candidate == target:
            return valid_count
        if candidate > target:
            break
    fail("not_found", "Event occurrence not found.", 404)


def split_recurrence_rules(
    event: CalendarEvent,
    *,
    original_occurrence_key: str,
) -> tuple[dict, dict]:
    original_date = parse_original_occurrence(event, original_occurrence_key).date()
    root_rule = json.loads(event.recurrence_json or "null")
    successor_rule = json.loads(event.recurrence_json or "null")
    end = successor_rule.get("end") or {}
    if end.get("kind") == "after_count":
        remaining = int(end["count"]) - occurrence_position(
            event, original_occurrence_key
        ) + 1
        successor_rule["end"] = {"kind": "after_count", "count": remaining}
    root_rule["end"] = {
        "kind": "on_date",
        "date": (original_date - timedelta(days=1)).isoformat(),
    }
    return root_rule, successor_rule


__all__ = [
    "canonical_occurrence_key",
    "canonical_single_occurrence_key",
    "occurrence_position",
    "original_occurrence_date",
    "parse_original_occurrence",
    "split_recurrence_rules",
]
