"""Safe occurrence conflict indicators using actual travel/resource intervals."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
import heapq
from zoneinfo import ZoneInfo

from app.services.calendar.access import fail
from app.services.calendar.read_occurrences import InternalOccurrence
from app.services.calendar.read_range_support import RangeContext, utc_value
from app.services.calendar.schedule import ScheduleError, resolve_local_time


OccurrenceKey = tuple[datetime, str, str]


@dataclass(frozen=True, slots=True)
class ConflictInterval:
    start: datetime
    end: datetime
    people: tuple[str, ...]
    resources: tuple[str, ...]
    occurrence_key: OccurrenceKey


def _day_shift(context: RangeContext, row: InternalOccurrence) -> timedelta:
    event = context.events[row.effective_event_id]
    source_day = (
        date.fromisoformat(event.start_local)
        if event.all_day
        else datetime.fromisoformat(event.start_local).date()
    )
    occurrence_day = row.start_utc.astimezone(ZoneInfo(event.timezone)).date()
    return occurrence_day - source_day


def _resolve_interval(
    start_local: str,
    end_local: str,
    timezone: str,
    day_shift: timedelta,
    offset_choice: str | None = None,
) -> tuple[datetime, datetime] | None:
    fold = {"earlier": 0, "later": 1}.get(offset_choice)
    try:
        start = resolve_local_time(
            datetime.fromisoformat(start_local) + day_shift,
            timezone,
            fold=fold,
            recurring=True,
        )
        end = resolve_local_time(
            datetime.fromisoformat(end_local) + day_shift,
            timezone,
            fold=fold,
            recurring=True,
        )
    except (ScheduleError, ValueError):
        fail("service_unavailable", "Stored Calendar interval is invalid.", 503)
    if start is None or end is None:
        return None
    start_utc, end_utc = start.astimezone(UTC), end.astimezone(UTC)
    if end_utc <= start_utc:
        fail("service_unavailable", "Stored Calendar interval is invalid.", 503)
    return start_utc, end_utc


def _register_subjects(
    subjects: tuple[str, ...],
    active_by_subject: dict[str, dict[OccurrenceKey, int]],
    key: OccurrenceKey,
    conflicts: set[OccurrenceKey],
) -> None:
    for subject in subjects:
        active = active_by_subject.get(subject)
        if active is None:
            active_by_subject[subject] = {key: 1}
            continue
        other = next((active_key for active_key in active if active_key != key), None)
        if other is not None:
            # Every additional distinct key found active for this subject already
            # overlapped a prior active key when it was registered. One witness is
            # therefore sufficient to mark the new key without an all-against-all
            # scan of a dense calendar.
            conflicts.add(key)
            conflicts.add(other)
        active[key] = active.get(key, 0) + 1


def _remove_subjects(
    subjects: tuple[str, ...],
    active_by_subject: dict[str, dict[OccurrenceKey, int]],
    key: OccurrenceKey,
) -> None:
    for subject in subjects:
        active = active_by_subject[subject]
        count = active[key] - 1
        if count:
            active[key] = count
        else:
            del active[key]
        if not active:
            del active_by_subject[subject]


def occurrence_conflict_keys(
    occurrences: list[InternalOccurrence], context: RangeContext
) -> set[OccurrenceKey]:
    intervals: list[ConflictInterval] = []
    for row in occurrences:
        event = context.events[row.effective_event_id]
        if event.status in {"cancelled", "deleted"} or event.busy_mode == "free":
            continue
        key = (utc_value(row.start_utc), row.event_id, row.original_occurrence_key)
        if row.person_ids:
            intervals.append(
                ConflictInterval(
                    row.start_utc,
                    row.end_utc,
                    row.person_ids,
                    (),
                    key,
                )
            )
        reservations = context.reservations.get(event.id, ())
        legs = context.transport_legs.get(event.id, ())
        if not reservations and not legs:
            continue
        shift = _day_shift(context, row)
        for reservation in reservations:
            resolved = _resolve_interval(
                reservation.start_local,
                reservation.end_local,
                reservation.timezone,
                shift,
            )
            if resolved is not None:
                intervals.append(
                    ConflictInterval(
                        *resolved,
                        (),
                        (reservation.resource_id,),
                        key,
                    )
                )
        for leg in legs:
            resolved = _resolve_interval(
                leg.start_local,
                leg.end_local,
                leg.timezone,
                shift,
                leg.offset_choice,
            )
            if resolved is None:
                continue
            intervals.append(
                ConflictInterval(
                    *resolved,
                    (leg.driver_member_id,),
                    leg.resource_ids,
                    key,
                )
            )
    intervals.sort(key=lambda item: (item.start, item.end, item.occurrence_key))
    active_people: dict[str, dict[OccurrenceKey, int]] = {}
    active_resources: dict[str, dict[OccurrenceKey, int]] = {}
    active_heap: list[tuple[datetime, int, ConflictInterval]] = []
    conflicts: set[OccurrenceKey] = set()
    for sequence, current in enumerate(intervals):
        while active_heap and active_heap[0][0] <= current.start:
            _, _, expired = heapq.heappop(active_heap)
            _remove_subjects(
                expired.people, active_people, expired.occurrence_key
            )
            _remove_subjects(
                expired.resources, active_resources, expired.occurrence_key
            )
        _register_subjects(
            current.people, active_people, current.occurrence_key, conflicts
        )
        _register_subjects(
            current.resources, active_resources, current.occurrence_key, conflicts
        )
        heapq.heappush(active_heap, (current.end, sequence, current))
    return conflicts


__all__ = ["occurrence_conflict_keys"]
