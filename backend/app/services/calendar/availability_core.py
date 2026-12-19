from __future__ import annotations

from bisect import bisect_left
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from enum import Enum
from typing import Sequence

from app.services.calendar.schedule import ScheduleError, ScheduleLimitError, resolve_local_time, validate_interval


MAX_SEARCH_DAYS = 90
MAX_SEARCH_STEPS = 30_000


class ConflictSeverity(str, Enum):
    BLOCKING = "blocking"
    WARNING = "warning"
    UNKNOWN = "unknown"


class AvailabilityChangedError(ScheduleError):
    code = "AVAILABILITY_CHANGED"


@dataclass(frozen=True, slots=True)
class Coverage:
    checked_through: datetime
    complete: bool


@dataclass(frozen=True, slots=True)
class CandidateInterval:
    start: datetime
    end: datetime
    required_subject_ids: tuple[str, ...] = ()
    optional_subject_ids: tuple[str, ...] = ()
    resource_ids: tuple[str, ...] = ()
    exclude_event_id: str | None = None
    buffer_before: timedelta = timedelta(0)
    buffer_after: timedelta = timedelta(0)

    def __post_init__(self) -> None:
        validate_interval(self.start, self.end)
        if any(
            len(group) != len(set(group))
            for group in (self.required_subject_ids, self.optional_subject_ids, self.resource_ids)
        ):
            raise ScheduleError("Availability subjects must be unique within each role.")
        if set(self.required_subject_ids) & set(self.optional_subject_ids):
            raise ScheduleError("A person cannot be both required and optional.")
        if not self.required_subject_ids and not self.optional_subject_ids and not self.resource_ids:
            raise ScheduleError("Availability requires a person or resource.")
        if not timedelta(0) <= self.buffer_before <= timedelta(days=1):
            raise ScheduleError("Candidate before-buffer is outside the supported range.")
        if not timedelta(0) <= self.buffer_after <= timedelta(days=1):
            raise ScheduleError("Candidate after-buffer is outside the supported range.")


@dataclass(frozen=True, slots=True)
class BusyInterval:
    start: datetime
    end: datetime
    subject_id: str
    severity: ConflictSeverity
    buffer_before: timedelta = timedelta(0)
    buffer_after: timedelta = timedelta(0)
    detail: str | None = None
    reveal_details: bool = False
    share_busy: bool = True
    source_id: str | None = None
    source_revision: int = 0
    reason: str = "busy"
    subject_kind: str = "member"

    def __post_init__(self) -> None:
        validate_interval(self.start, self.end, max_duration=timedelta(days=367))
        if self.buffer_before < timedelta(0) or self.buffer_after < timedelta(0):
            raise ScheduleError("Travel/setup buffers cannot be negative.")
        if self.buffer_before > timedelta(days=1) or self.buffer_after > timedelta(days=1):
            raise ScheduleError("Travel/setup buffer exceeds one day.")


@dataclass(frozen=True, slots=True)
class PublicConflict:
    subject_id: str | None
    severity: ConflictSeverity
    overlap_start: datetime
    overlap_end: datetime
    label: str
    source_id: str | None = None
    reason: str = "busy"
    subject_kind: str = "member"


@dataclass(frozen=True, slots=True)
class AvailabilityResult:
    conflicts: tuple[PublicConflict, ...]
    complete: bool
    checked_through: datetime

    @property
    def all_clear(self) -> bool:
        return self.complete and not self.conflicts


@dataclass(frozen=True, slots=True)
class AvailabilitySearch:
    window_start: datetime
    window_end: datetime
    duration: timedelta
    zone: str
    required_subject_ids: tuple[str, ...]
    optional_subject_ids: tuple[str, ...] = ()
    resource_ids: tuple[str, ...] = ()
    earliest_local: time = time(7)
    latest_local: time = time(21)
    preferred_weekdays: tuple[int, ...] = ()
    step: timedelta = timedelta(minutes=15)
    max_results: int = 3
    buffer_before: timedelta = timedelta(0)
    buffer_after: timedelta = timedelta(0)

    def __post_init__(self) -> None:
        validate_interval(self.window_start, self.window_end, max_duration=timedelta(days=MAX_SEARCH_DAYS))
        if not timedelta(minutes=5) <= self.duration <= timedelta(days=7):
            raise ScheduleError("Requested duration is outside the supported range.")
        if not timedelta(minutes=5) <= self.step <= timedelta(hours=1):
            raise ScheduleError("Suggestion step is outside the supported range.")
        if self.step.total_seconds() % 60:
            raise ScheduleError("Suggestion step must use whole minutes.")
        if not 1 <= self.max_results <= 3:
            raise ScheduleError("At most three alternatives can be requested.")
        if self.latest_local <= self.earliest_local:
            raise ScheduleError("Latest local time must be after earliest local time.")
        if any(day not in range(7) for day in self.preferred_weekdays):
            raise ScheduleError("Preferred weekdays are invalid.")
        CandidateInterval(
            self.window_start,
            min(self.window_end, self.window_start + self.duration),
            self.required_subject_ids,
            self.optional_subject_ids,
            self.resource_ids,
            None,
            self.buffer_before,
            self.buffer_after,
        )


@dataclass(frozen=True, slots=True)
class TimeSuggestion:
    start: datetime
    end: datetime
    optional_conflicts: int
    travel_pressure_minutes: int
    assurance: str


@dataclass(frozen=True, slots=True)
class AvailabilityRecheck:
    token: str
    result: AvailabilityResult


def interval_overlap(candidate: CandidateInterval, busy: BusyInterval) -> tuple[datetime, datetime] | None:
    busy_start = busy.start.astimezone(UTC) - busy.buffer_before
    busy_end = busy.end.astimezone(UTC) + busy.buffer_after
    start = max(candidate.start.astimezone(UTC) - candidate.buffer_before, busy_start)
    end = min(candidate.end.astimezone(UTC) + candidate.buffer_after, busy_end)
    return (start, end) if start < end else None


def classify_conflicts(
    candidate: CandidateInterval,
    busy_intervals: Sequence[BusyInterval],
    *,
    coverage: Coverage | None = None,
) -> AvailabilityResult:
    relevant = set(candidate.required_subject_ids + candidate.optional_subject_ids + candidate.resource_ids)
    conflicts: list[PublicConflict] = []
    for busy in busy_intervals:
        if busy.subject_id not in relevant:
            continue
        overlap = interval_overlap(candidate, busy)
        if overlap is None:
            continue
        severity = busy.severity
        if busy.subject_id in candidate.optional_subject_ids and severity is ConflictSeverity.BLOCKING:
            severity = ConflictSeverity.WARNING
        if not busy.reveal_details and not busy.share_busy:
            severity = ConflictSeverity.UNKNOWN
            label = "Availability unknown"
            source_id = None
            subject_id = None
            reason = "availability_unknown"
        elif busy.reveal_details:
            label = busy.detail or ("Resource unavailable" if busy.subject_id in candidate.resource_ids else "Busy")
            source_id = busy.source_id
            subject_id = busy.subject_id
            reason = busy.reason
        else:
            label = "Busy"
            source_id = None
            subject_id = busy.subject_id
            reason = busy.reason
        conflicts.append(PublicConflict(subject_id, severity, overlap[0], overlap[1], label, source_id, reason, busy.subject_kind))

    coverage = coverage or Coverage(candidate.end, True)
    if not coverage.complete or coverage.checked_through < candidate.end:
        unknown_start = max(candidate.start, min(candidate.end, coverage.checked_through))
        conflicts.append(
            PublicConflict(
                None,
                ConflictSeverity.UNKNOWN,
                unknown_start,
                candidate.end,
                "Availability unknown",
                reason="availability_unknown",
            )
        )
    conflicts.sort(key=lambda item: (item.overlap_start, item.overlap_end, item.subject_id or "", item.severity.value))
    return AvailabilityResult(tuple(conflicts), coverage.complete and coverage.checked_through >= candidate.end, coverage.checked_through)


def _merge_ranges(values: Sequence[tuple[datetime, datetime]]) -> tuple[tuple[datetime, datetime], ...]:
    merged: list[list[datetime]] = []
    for start, end in sorted(values):
        if not merged or start > merged[-1][1]:
            merged.append([start, end])
        elif end > merged[-1][1]:
            merged[-1][1] = end
    return tuple((item[0], item[1]) for item in merged)


def _range_overlaps(
    ranges: Sequence[tuple[datetime, datetime]], start: datetime, end: datetime
) -> bool:
    if not ranges:
        return False
    index = bisect_left(ranges, (end, end))
    return index > 0 and ranges[index - 1][1] > start


@dataclass(frozen=True, slots=True)
class SuggestionIndex:
    blocking: tuple[tuple[datetime, datetime], ...]
    optional_warnings: tuple[tuple[tuple[datetime, datetime], ...], ...]
    other_warnings: tuple[tuple[tuple[datetime, datetime], ...], ...]
    pressure: tuple[tuple[datetime, datetime], ...]


def build_suggestion_index(search: AvailabilitySearch, busy_intervals: Sequence[BusyInterval]) -> SuggestionIndex:
    required = set(search.required_subject_ids)
    optional = set(search.optional_subject_ids)
    resources = set(search.resource_ids)
    blocking: list[tuple[datetime, datetime]] = []
    optional_warning_by_subject: dict[str, list[tuple[datetime, datetime]]] = {}
    other_warning_by_subject: dict[str, list[tuple[datetime, datetime]]] = {}
    pressure: list[tuple[datetime, datetime]] = []
    for busy in busy_intervals:
        if busy.subject_id not in required | optional | resources:
            continue
        start = busy.start.astimezone(UTC) - busy.buffer_before
        end = busy.end.astimezone(UTC) + busy.buffer_after
        hidden_unknown = not busy.reveal_details and not busy.share_busy
        severity = ConflictSeverity.UNKNOWN if hidden_unknown else busy.severity
        if busy.subject_id in optional and severity is ConflictSeverity.BLOCKING:
            severity = ConflictSeverity.WARNING
        if severity in (ConflictSeverity.BLOCKING, ConflictSeverity.UNKNOWN):
            blocking.append((start, end))
        elif busy.subject_id in optional:
            optional_warning_by_subject.setdefault(busy.subject_id, []).append((start, end))
        else:
            other_warning_by_subject.setdefault(busy.subject_id, []).append((start, end))
        if busy.buffer_before:
            pressure.append((busy.start.astimezone(UTC) - busy.buffer_before, busy.start.astimezone(UTC)))
        if busy.buffer_after:
            pressure.append((busy.end.astimezone(UTC), busy.end.astimezone(UTC) + busy.buffer_after))
    return SuggestionIndex(
        _merge_ranges(blocking),
        tuple(_merge_ranges(values) for _, values in sorted(optional_warning_by_subject.items())),
        tuple(_merge_ranges(values) for _, values in sorted(other_warning_by_subject.items())),
        _merge_ranges(pressure),
    )


def score_candidate(candidate: CandidateInterval, index: SuggestionIndex) -> tuple[int, int, int] | None:
    effective_start = candidate.start.astimezone(UTC) - candidate.buffer_before
    effective_end = candidate.end.astimezone(UTC) + candidate.buffer_after
    if _range_overlaps(index.blocking, effective_start, effective_end):
        return None
    optional_warnings = sum(
        _range_overlaps(values, effective_start, effective_end)
        for values in index.optional_warnings
    )
    other_warnings = sum(
        _range_overlaps(values, effective_start, effective_end)
        for values in index.other_warnings
    )
    pressure_seconds = 0
    pressure_index = bisect_left(index.pressure, (candidate.end.astimezone(UTC), candidate.end.astimezone(UTC))) - 1
    while pressure_index >= 0:
        start, end = index.pressure[pressure_index]
        if end <= candidate.start.astimezone(UTC):
            break
        overlap_start = max(candidate.start.astimezone(UTC), start)
        overlap_end = min(candidate.end.astimezone(UTC), end)
        if overlap_start < overlap_end:
            pressure_seconds += int((overlap_end - overlap_start).total_seconds())
        pressure_index -= 1
    return optional_warnings, other_warnings, pressure_seconds // 60


def suggest_times(
    search: AvailabilitySearch,
    busy_intervals: Sequence[BusyInterval],
    availability_windows: Sequence[tuple[datetime, datetime]] = (),
) -> list[TimeSuggestion]:
    ranked: list[tuple[tuple[int, int, int, datetime], TimeSuggestion]] = []
    index = build_suggestion_index(search, busy_intervals)
    for start, end in iter_candidate_starts(search, availability_windows):
        candidate = CandidateInterval(
            start,
            end,
            search.required_subject_ids,
            search.optional_subject_ids,
            search.resource_ids,
            buffer_before=search.buffer_before,
            buffer_after=search.buffer_after,
        )
        score = score_candidate(candidate, index)
        if score is None:
            continue
        optional, other_warnings, pressure = score
        distance = int((start - search.window_start.astimezone(UTC)).total_seconds())
        suggestion = TimeSuggestion(
            start,
            end,
            optional,
            pressure,
            "clear" if not optional and not other_warnings else "warning",
        )
        ranked.append(((optional + other_warnings, pressure, distance, start), suggestion))
    ranked.sort(key=lambda item: item[0])
    return [item[1] for item in ranked[: search.max_results]]


def iter_candidate_starts(
    search: AvailabilitySearch,
    availability_windows: Sequence[tuple[datetime, datetime]] = (),
):
    if availability_windows and len(availability_windows) > 500:
        raise ScheduleLimitError("Availability-window limit exceeded.")
    local_cursor = search.window_start.astimezone(__import__("zoneinfo").ZoneInfo(search.zone)).date()
    local_last = search.window_end.astimezone(__import__("zoneinfo").ZoneInfo(search.zone)).date()
    steps = 0
    while local_cursor <= local_last:
        if not search.preferred_weekdays or local_cursor.weekday() in search.preferred_weekdays:
            local_start = datetime.combine(local_cursor, search.earliest_local)
            local_limit = datetime.combine(local_cursor, search.latest_local)
            while local_start + search.duration <= local_limit:
                steps += 1
                if steps > MAX_SEARCH_STEPS:
                    raise ScheduleLimitError("Suggestion search exceeded its hard step limit.")
                try:
                    start = resolve_local_time(local_start, search.zone, fold=0).astimezone(UTC)
                except ScheduleError:
                    local_start += search.step
                    continue
                end = start + search.duration
                if start < search.window_start.astimezone(UTC) or end > search.window_end.astimezone(UTC):
                    local_start += search.step
                    continue
                if availability_windows and not any(window_start <= start and end <= window_end for window_start, window_end in availability_windows):
                    local_start += search.step
                    continue
                yield start, end
                local_start += search.step
        local_cursor += timedelta(days=1)



__all__ = ["AvailabilityResult", "AvailabilitySearch", "BusyInterval", "CandidateInterval", "ConflictSeverity", "Coverage", "PublicConflict", "TimeSuggestion", "build_suggestion_index", "classify_conflicts", "interval_overlap", "iter_candidate_starts", "score_candidate", "suggest_times"]
