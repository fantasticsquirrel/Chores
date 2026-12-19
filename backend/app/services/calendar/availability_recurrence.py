from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any, Mapping, Sequence

from app.services.calendar.availability_core import (
    AvailabilityResult, AvailabilitySearch, BusyInterval, CandidateInterval,
    Coverage, PublicConflict, TimeSuggestion, build_suggestion_index,
    classify_conflicts, iter_candidate_starts, score_candidate,
)
from app.services.calendar.schedule import ScheduleError, ScheduleLimitError


def value(source: object, name: str, default: Any = None) -> Any:
    if isinstance(source, Mapping):
        return source.get(name, default)
    return getattr(source, name, default)


def utc_text(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="seconds")


def expand_candidate_recurrence(
    start: datetime,
    search: AvailabilitySearch,
    recurrence: object,
    *,
    max_occurrences: int = 100,
) -> tuple[CandidateInterval, ...]:
    from app.services.calendar.recurrence import (
        OccurrenceException,
        RecurrenceSchedule,
        expand_recurrence,
        parse_recurrence_rule,
    )
    from app.services.calendar.schedule import get_zone

    raw = recurrence.model_dump(mode="json") if hasattr(recurrence, "model_dump") else recurrence
    rule = parse_recurrence_rule(raw)
    if rule is None:
        raise ScheduleError("Recurring availability requires a recurrence rule.")
    zone = get_zone(search.zone)
    local_start = start.astimezone(zone).replace(tzinfo=None)
    fold = 1 if value(recurrence, "ambiguous_time", "earlier") == "later" else 0
    schedule = RecurrenceSchedule(local_start, search.duration, search.zone, rule, fold)
    exceptions = tuple(
        OccurrenceException(datetime.combine(value, local_start.time()), cancelled=True)
        for value in (value(recurrence, "excluded_dates", ()) or ())
    )
    extras = tuple(
        datetime.combine(value, local_start.time())
        for value in (value(recurrence, "additional_dates", ()) or ())
    )
    occurrences = expand_recurrence(
        schedule,
        window_start=start,
        window_end=min(search.window_end, start + timedelta(days=90)),
        exceptions=exceptions,
        extra_dates=extras,
        limit=max_occurrences,
    )
    return tuple(
        CandidateInterval(
            item.start_utc,
            item.end_utc,
            search.required_subject_ids,
            search.optional_subject_ids,
            search.resource_ids,
            buffer_before=search.buffer_before,
            buffer_after=search.buffer_after,
        )
        for item in occurrences
    )


def classify_recurring_conflicts(
    candidates: Sequence[CandidateInterval],
    busy_intervals: Sequence[BusyInterval],
    *,
    complete: bool = True,
) -> AvailabilityResult:
    if not candidates:
        raise ScheduleError("Recurrence produced no valid occurrences in the checked horizon.")
    conflicts: list[PublicConflict] = []
    for candidate in candidates:
        result = classify_conflicts(
            candidate,
            busy_intervals,
            coverage=Coverage(candidate.end if complete else candidate.start, complete),
        )
        conflicts.extend(result.conflicts)
    deduplicated = tuple(
        dict.fromkeys(
            (
                item.subject_id,
                item.severity,
                item.overlap_start,
                item.overlap_end,
                item.label,
                item.source_id,
                item.reason,
                item.subject_kind,
            )
            for item in conflicts
        )
    )
    packed = tuple(PublicConflict(*values) for values in deduplicated)
    return AvailabilityResult(packed, complete, max(item.end for item in candidates))


def candidate_series_revision(candidates: Sequence[CandidateInterval]) -> tuple[str, int]:
    encoded = json.dumps(
        [
            (
                utc_text(item.start),
                utc_text(item.end),
                sorted(item.required_subject_ids),
                sorted(item.optional_subject_ids),
                sorted(item.resource_ids),
            )
            for item in candidates
        ],
        separators=(",", ":"),
    ).encode()
    return f"candidate-series:{hashlib.sha256(encoded).hexdigest()[:16]}", len(candidates)


def suggest_recurring_times(
    search: AvailabilitySearch,
    busy_intervals: Sequence[BusyInterval],
    recurrence: object,
) -> list[TimeSuggestion]:
    ranked: list[tuple[tuple[int, int, int, datetime], TimeSuggestion]] = []
    index = build_suggestion_index(search, busy_intervals)
    for start, end in iter_candidate_starts(search):
        try:
            candidates = expand_candidate_recurrence(start, search, recurrence)
        except ScheduleLimitError:
            continue
        scores = [score_candidate(candidate, index) for candidate in candidates]
        if any(score is None for score in scores):
            continue
        optional = sum(score[0] for score in scores if score is not None)
        other_warnings = sum(score[1] for score in scores if score is not None)
        pressure = sum(score[2] for score in scores if score is not None)
        distance = int((start - search.window_start.astimezone(UTC)).total_seconds())
        ranked.append(
            (
                (optional + other_warnings, pressure, distance, start),
                TimeSuggestion(
                    start,
                    end,
                    optional,
                    pressure,
                    "clear" if not optional and not other_warnings else "warning",
                ),
            )
        )
        # Keep ranking memory bounded while retaining ample candidates for three
        # distinct answers. The generator itself is already hard-limited.
        if len(ranked) > 1000:
            ranked.sort(key=lambda item: item[0])
            ranked = ranked[:100]
    ranked.sort(key=lambda item: item[0])
    return [item[1] for item in ranked[: search.max_results]]



__all__ = ["candidate_series_revision", "classify_recurring_conflicts", "expand_candidate_recurrence", "suggest_recurring_times"]
