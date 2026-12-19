"""Bounded, occurrence-exact Calendar conflict discovery."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, tzinfo
from typing import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarMember,
    CalendarMemberWindow,
)
from app.models.calendar_conflict_scan import CalendarConflictWitness
from app.services.calendar.availability_adapter_effective import (
    load_effective_busy_projection,
)
from app.services.calendar.availability_core import ConflictSeverity
from app.services.calendar.access import CalendarError
from app.services.calendar.membership_dates import (
    load_household_membership_zone,
    membership_day,
)
from app.services.calendar.read_busy import (
    fetch_household_busy_occurrences,
    find_event_occurrence,
)


MAX_DISCOVERY_SEGMENTS = 10_000
MAX_DISCOVERY_PAIRS = 10_000
MAX_PAIR_COMPARISONS = 200_000
SOURCE_EDGE_LOOKAROUND = timedelta(days=1)


class ConflictDiscoveryIncomplete(RuntimeError):
    """The bounded projection could not prove complete household coverage."""


@dataclass(frozen=True, slots=True)
class ConflictOccurrence:
    event_id: str
    occurrence_key: str
    start: datetime
    end: datetime

    @property
    def identity(self) -> tuple[str, str]:
        return self.event_id, self.occurrence_key


@dataclass(frozen=True, slots=True)
class ConflictPair:
    left: ConflictOccurrence
    right: ConflictOccurrence
    subject_id: str
    overlap_start: datetime
    overlap_end: datetime

    @property
    def identity(self) -> tuple[str, str, str, str]:
        return (*self.left.identity, *self.right.identity)

    @property
    def sort_key(self) -> tuple[str, str, str, str, str]:
        return (*self.identity, self.subject_id)

    @property
    def expires_at(self) -> datetime:
        return max(self.left.end, self.right.end) + timedelta(days=1)


def _aware_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _base_occurrence_key(value: str) -> str:
    return value.split(":transport:", 1)[0]


def _canonical_pair(
    left: ConflictOccurrence, right: ConflictOccurrence
) -> tuple[ConflictOccurrence, ConflictOccurrence]:
    return (left, right) if left.identity < right.identity else (right, left)


def _member_active_at(
    *,
    member: CalendarMember,
    instant: datetime,
    zone: tzinfo | None,
    windows: Sequence[CalendarMemberWindow],
) -> bool:
    if zone is None:
        return False
    local_date = membership_day(instant, zone)
    if windows:
        return any(
            local_date >= row.active_from
            and (row.active_until is None or local_date < row.active_until)
            for row in windows
        )
    return bool(
        (member.active_from is None or local_date >= member.active_from)
        and (member.active_until is None or local_date < member.active_until)
    )


def _membership_activity(
    session: Session,
    *,
    household_id: int,
    member_ids: Sequence[str],
) -> tuple[tzinfo | None, dict[str, list[CalendarMemberWindow]]]:
    zone = load_household_membership_zone(session, household_id=household_id)
    grouped: dict[str, list[CalendarMemberWindow]] = defaultdict(list)
    for row in session.scalars(
        select(CalendarMemberWindow).where(
            CalendarMemberWindow.household_id == household_id,
            CalendarMemberWindow.member_id.in_(tuple(member_ids) or ("",)),
        )
    ):
        grouped[row.member_id].append(row)
    return zone, grouped


def _exact_blocking_identities(
    session: Session,
    *,
    household_id: int,
    rows: Sequence[object],
    projected: set[tuple[str, str, datetime, datetime, bool]],
) -> set[tuple[str, str, str, datetime, datetime]]:
    """Attach blocking semantics to the exact original occurrence key."""

    effective_ids = {row.effective_event_id for row in rows}
    events = {
        row.id: row
        for row in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == household_id,
                CalendarEvent.id.in_(effective_ids or {""}),
            )
        )
    }
    participants = {
        (row.event_id, row.member_id): row
        for row in session.scalars(
            select(CalendarEventParticipant).where(
                CalendarEventParticipant.household_id == household_id,
                CalendarEventParticipant.event_id.in_(effective_ids or {""}),
            )
        )
    }
    root_ids = {row.event_id for row in rows}
    responses = {
        (row.event_id, row.original_occurrence_key, row.member_id): row.response
        for row in session.scalars(
            select(CalendarEventOccurrenceResponse).where(
                CalendarEventOccurrenceResponse.household_id == household_id,
                CalendarEventOccurrenceResponse.event_id.in_(root_ids or {""}),
            )
        )
    }
    result: set[tuple[str, str, str, datetime, datetime]] = set()
    for row in rows:
        is_transport = ":transport:" in row.original_occurrence_key
        occurrence_key = _base_occurrence_key(row.original_occurrence_key)
        row_start = _aware_utc(row.start_utc)
        row_end = _aware_utc(row.end_utc)
        effective = events.get(row.effective_event_id)
        if (
            effective is None
            or effective.status != "confirmed"
            or effective.busy_mode != "busy"
        ):
            continue
        for subject_id in row.person_ids:
            if (
                row.event_id,
                subject_id,
                row_start,
                row_end,
                is_transport,
            ) not in projected:
                continue
            participant = participants.get((row.effective_event_id, subject_id))
            if participant is not None:
                response = responses.get(
                    (row.event_id, occurrence_key, subject_id),
                    participant.response,
                )
                if (
                    response in {"maybe", "declined"}
                    or participant.role == "follower"
                    or (participant.role == "optional" and response != "going")
                ):
                    continue
            result.add(
                (row.event_id, occurrence_key, subject_id, row_start, row_end)
            )
    return result


def discover_conflict_pairs(
    session: Session,
    *,
    household_id: int,
    range_start: datetime,
    range_end: datetime,
    member_ids: Sequence[str] | None = None,
    only_event_id: str | None = None,
    require_series: bool = True,
) -> list[ConflictPair]:
    """Return deterministic blocking member collisions for a complete range.

    Effective availability remains the semantic authority. Busy occurrences are
    joined to recover stable root/original identities, then exact participant
    responses disambiguate equal-time sibling occurrences and transport legs.
    """

    start = _aware_utc(range_start)
    end = _aware_utc(range_end)
    if start >= end:
        return []
    members = list(
        session.scalars(
            select(CalendarMember).where(
                CalendarMember.household_id == household_id,
                CalendarMember.active_until.is_(None),
                *(
                    (CalendarMember.id.in_(tuple(set(member_ids)) or ("",)),)
                    if member_ids is not None
                    else ()
                ),
            )
        )
    )
    if not members:
        return []
    wanted = tuple(sorted(row.id for row in members))
    source_start = start - SOURCE_EDGE_LOOKAROUND
    source_end = end + SOURCE_EDGE_LOOKAROUND
    projection = load_effective_busy_projection(
        session,
        household_id=household_id,
        actor_member_id=wanted[0],
        requested_member_ids=wanted,
        requested_resource_ids=(),
        inspection_start=source_start,
        inspection_end=source_end,
        buffer_before=timedelta(0),
        buffer_after=timedelta(0),
        related_interval_ids=set(),
        exclude_event_id=None,
    )
    if not projection.complete:
        raise ConflictDiscoveryIncomplete("effective_projection_incomplete")
    try:
        rows = fetch_household_busy_occurrences(
            session,
            household_id=household_id,
            range_start=source_start,
            range_end=source_end,
            person_ids=wanted,
            resource_ids=(),
            limit=2001,
        )
    except CalendarError as exc:
        if exc.code == "page_incomplete":
            raise ConflictDiscoveryIncomplete("source_occurrence_limit") from exc
        raise

    blocking = {
        (
            str(item.source_id),
            item.subject_id,
            _aware_utc(item.start),
            _aware_utc(item.end),
            item.reason == "travel",
        )
        for item in projection.busy
        if item.source_id is not None
        and item.subject_kind == "member"
        and item.severity is ConflictSeverity.BLOCKING
    }
    exact_blocking = _exact_blocking_identities(
        session,
        household_id=household_id,
        rows=rows,
        projected=blocking,
    )
    segments: dict[
        tuple[str, str, str, datetime, datetime], ConflictOccurrence
    ] = {}
    for row in rows:
        row_start = _aware_utc(row.start_utc)
        row_end = _aware_utc(row.end_utc)
        for subject_id in row.person_ids:
            occurrence_key = _base_occurrence_key(row.original_occurrence_key)
            if (
                row.event_id,
                occurrence_key,
                subject_id,
                row_start,
                row_end,
            ) not in exact_blocking:
                continue
            occurrence = ConflictOccurrence(
                event_id=row.event_id,
                occurrence_key=occurrence_key,
                start=row_start,
                end=row_end,
            )
            segment_key = (
                subject_id,
                *occurrence.identity,
                occurrence.start,
                occurrence.end,
            )
            if segment_key not in segments:
                if len(segments) >= MAX_DISCOVERY_SEGMENTS:
                    raise ConflictDiscoveryIncomplete("segment_limit")
                segments[segment_key] = occurrence

    event_ids = {row.event_id for row in segments.values()}
    events = {
        row.id: row
        for row in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == household_id,
                CalendarEvent.id.in_(event_ids or {""}),
            )
        )
    }
    members_by_id = {row.id: row for row in members}
    membership_zone, membership_windows = _membership_activity(
        session,
        household_id=household_id,
        member_ids=wanted,
    )
    by_subject: dict[str, list[ConflictOccurrence]] = defaultdict(list)
    for (subject_id, _, _, _, _), occurrence in segments.items():
        by_subject[subject_id].append(occurrence)

    result: dict[tuple[str, str, str, str, str], ConflictPair] = {}
    comparisons = 0
    for subject_id, subject_segments in sorted(by_subject.items()):
        active: list[ConflictOccurrence] = []
        for current in sorted(
            subject_segments,
            key=lambda row: (row.start, row.end, row.event_id, row.occurrence_key),
        ):
            active = [row for row in active if row.end > current.start]
            if comparisons + len(active) > MAX_PAIR_COMPARISONS:
                raise ConflictDiscoveryIncomplete("pair_comparison_limit")
            for other in active:
                comparisons += 1
                if other.identity == current.identity:
                    continue
                left, right = _canonical_pair(other, current)
                if only_event_id is not None and only_event_id not in {
                    left.event_id,
                    right.event_id,
                }:
                    continue
                if require_series and not any(
                    events[event_id].recurrence_json is not None
                    for event_id in (left.event_id, right.event_id)
                    if event_id in events
                ):
                    continue
                overlap_start = max(left.start, right.start, start)
                overlap_end = min(left.end, right.end, end)
                member = members_by_id.get(subject_id)
                if (
                    overlap_start >= overlap_end
                    or member is None
                    or not _member_active_at(
                        member=member,
                        instant=overlap_start,
                        zone=membership_zone,
                        windows=membership_windows.get(member.id, ()),
                    )
                ):
                    continue
                pair = ConflictPair(
                    left=left,
                    right=right,
                    subject_id=subject_id,
                    overlap_start=overlap_start,
                    overlap_end=overlap_end,
                )
                if pair.sort_key not in result:
                    if len(result) >= MAX_DISCOVERY_PAIRS:
                        raise ConflictDiscoveryIncomplete("pair_result_limit")
                    result[pair.sort_key] = pair
            active.append(current)
    return [result[key] for key in sorted(result)]


def witness_matches_pair(
    witness: CalendarConflictWitness, pair: ConflictPair
) -> bool:
    return pair.identity == (
        witness.left_event_id,
        witness.left_occurrence_key,
        witness.right_event_id,
        witness.right_occurrence_key,
    )


def current_witness_pair(
    session: Session,
    *,
    witness: CalendarConflictWitness,
    member_ids: Sequence[str],
) -> ConflictPair | None:
    """Reproject both witnessed occurrences and prove the collision still exists."""

    left = session.get(CalendarEvent, witness.left_event_id)
    right = session.get(CalendarEvent, witness.right_event_id)
    if (
        left is None
        or right is None
        or left.household_id != witness.household_id
        or right.household_id != witness.household_id
    ):
        return None
    try:
        left_occurrence = find_event_occurrence(
            session,
            event=left,
            original_occurrence_key=witness.left_occurrence_key,
        )
        right_occurrence = find_event_occurrence(
            session,
            event=right,
            original_occurrence_key=witness.right_occurrence_key,
        )
        range_start = min(
            _aware_utc(left_occurrence.start_utc),
            _aware_utc(right_occurrence.start_utc),
        ) - timedelta(days=1)
        range_end = max(
            _aware_utc(left_occurrence.end_utc),
            _aware_utc(right_occurrence.end_utc),
        ) + timedelta(days=1)
        pairs = discover_conflict_pairs(
            session,
            household_id=witness.household_id,
            range_start=range_start,
            range_end=range_end,
            member_ids=member_ids,
            require_series=False,
        )
    except (
        CalendarError,
        ConflictDiscoveryIncomplete,
        LookupError,
        TypeError,
        ValueError,
    ):
        return None
    return next((row for row in pairs if witness_matches_pair(witness, row)), None)


__all__ = [
    "ConflictDiscoveryIncomplete",
    "ConflictOccurrence",
    "ConflictPair",
    "current_witness_pair",
    "discover_conflict_pairs",
    "witness_matches_pair",
]
