from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Callable, Sequence

from sqlalchemy import select

from app.models.calendar import CalendarEvent, CalendarEventResource, CalendarEventTransportLeg
from app.services.calendar.availability_adapter_support import public_conflict, value
from app.services.calendar.availability_adapter_support import shifted_local_interval
from app.services.calendar.availability_core import (
    AvailabilitySearch,
    BusyInterval,
    CandidateInterval,
    ConflictSeverity,
    classify_conflicts,
    suggest_times,
)
from app.services.calendar.availability_recurrence import (
    candidate_series_revision,
    classify_recurring_conflicts,
    expand_candidate_recurrence,
    suggest_recurring_times,
)
from app.services.calendar.schedule import get_zone
from app.services.calendar.write_candidates import build_exact_candidates


def validate_exclude(session: object, actor: object, exclude: object | None) -> str | None:
    if exclude is None:
        return None
    from app.services.calendar.access import fail, require_event_manage

    exclude_id = str(value(exclude, "event_id"))
    event = session.scalar(
        select(CalendarEvent).where(
            CalendarEvent.id == exclude_id,
            CalendarEvent.household_id == value(actor, "household_id"),
        )
    )
    if event is None:
        fail("not_found", "Event not found.", 404)
    require_event_manage(session, event=event, actor=actor)
    if event.version != int(value(exclude, "expected_version")):
        fail(
            "stale_version",
            "Event changed; reload before checking availability.",
            409,
            current_version=event.version,
        )
    occurrence_key = value(exclude, "original_occurrence_key")
    if occurrence_key is not None:
        from app.services.calendar.read import find_event_occurrence

        find_event_occurrence(
            session, event=event, original_occurrence_key=str(occurrence_key)
        )
    return exclude_id


def prepare_exact_candidates(
    payload: object,
    *,
    exclude_event_id: str | None,
    required_ids: Sequence[str],
    optional_ids: Sequence[str],
    window_start: datetime,
    window_end: datetime,
    fail: Callable[..., None],
) -> tuple[tuple[CandidateInterval, ...] | None, datetime, datetime]:
    proposed = value(payload, "proposed_candidate")
    if proposed is None:
        return None, window_start, window_end
    candidates = build_exact_candidates(
        time_value=value(proposed, "time"),
        recurrence=value(payload, "recurrence"),
        required_member_ids=required_ids,
        optional_member_ids=optional_ids,
        transport_legs=value(proposed, "transport_legs", ()) or (),
        resource_reservations=value(proposed, "resource_reservations", ()) or (),
        busy_mode=str(value(proposed, "busy_mode", "busy")),
        exclude_event_id=exclude_event_id,
    )
    if not candidates:
        return candidates, window_start, window_end
    inspection_start = min(item.start for item in candidates)
    inspection_end = max(item.end for item in candidates)
    if inspection_start < window_start or inspection_end > window_end:
        fail(
            "validation_error",
            "The proposed event and its travel/resource intervals must fit inside the availability window.",
            422,
        )
    return candidates, inspection_start, inspection_end


def interval_source_ids(
    session: object,
    *,
    household_id: int,
    member_ids: Sequence[str],
    resource_ids: Sequence[str],
) -> set[str]:
    result = set(
        session.scalars(
            select(CalendarEventResource.event_id).where(
                CalendarEventResource.household_id == household_id,
                CalendarEventResource.resource_id.in_(tuple(resource_ids) or ("",)),
            )
        )
    )
    wanted_members = set(member_ids)
    wanted_resources = set(resource_ids)
    for leg in session.scalars(
        select(CalendarEventTransportLeg).where(
            CalendarEventTransportLeg.household_id == household_id
        )
    ):
        try:
            leg_resources = set(json.loads(leg.resource_ids_json))
        except (TypeError, ValueError, json.JSONDecodeError):
            continue
        if leg.driver_member_id in wanted_members or leg_resources & wanted_resources:
            result.add(leg.event_id)
    return result


def stored_resource_busy_intervals(
    session: object,
    rows: Sequence[object],
    *,
    household_id: int,
    resource_ids: Sequence[str],
) -> list[BusyInterval]:
    wanted = set(resource_ids)
    occurrence_rows = [
        row
        for row in rows
        if ":transport:" not in str(value(row, "original_occurrence_key", ""))
    ]
    effective_ids = {
        str(value(row, "effective_event_id", value(row, "event_id")))
        for row in occurrence_rows
    }
    events = {
        event.id: event
        for event in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == household_id,
                CalendarEvent.id.in_(tuple(effective_ids) or ("",)),
            )
        )
    }
    reservations: dict[str, list[CalendarEventResource]] = {}
    for reservation in session.scalars(
        select(CalendarEventResource).where(
            CalendarEventResource.household_id == household_id,
            CalendarEventResource.event_id.in_(tuple(effective_ids) or ("",)),
            CalendarEventResource.resource_id.in_(tuple(wanted) or ("",)),
        )
    ):
        reservations.setdefault(reservation.event_id, []).append(reservation)
    busy: list[BusyInterval] = []
    for row in occurrence_rows:
        effective_id = str(
            value(row, "effective_event_id", value(row, "event_id"))
        )
        event = events.get(effective_id)
        if event is None:
            continue
        occurrence_local = value(row, "start_utc", value(row, "starts_at")).astimezone(
            get_zone(event.timezone)
        ).replace(tzinfo=None)
        event_local = datetime.fromisoformat(event.start_local)
        for reservation in reservations.get(effective_id, ()):
            start, end = shifted_local_interval(
                event_local_start=event_local,
                occurrence_local_start=occurrence_local,
                interval_start=reservation.start_local,
                interval_end=reservation.end_local,
                zone=reservation.timezone,
            )
            busy.append(
                BusyInterval(
                    start,
                    end,
                    reservation.resource_id,
                    (
                        ConflictSeverity.WARNING
                        if event.status == "tentative" or event.busy_mode == "tentative"
                        else ConflictSeverity.BLOCKING
                    ),
                    reveal_details=False,
                    source_id=str(value(row, "event_id")),
                    source_revision=int(value(row, "revision", 0)),
                    reason="resource_reserved",
                    subject_kind="resource",
                )
            )
    return busy


def pack_alternatives(
    suggestions: Sequence[object],
    *,
    search: AvailabilitySearch,
    recurrence: object | None,
    busy: Sequence[BusyInterval],
    zone: str,
    resource_ids: Sequence[str],
    buffer_before: timedelta,
    buffer_after: timedelta,
) -> list[dict[str, object]]:
    packed: list[dict[str, object]] = []
    resource_set = set(resource_ids)
    for suggestion in suggestions:
        candidate = CandidateInterval(
            suggestion.start,
            suggestion.end,
            search.required_subject_ids,
            search.optional_subject_ids,
            search.resource_ids,
            buffer_before=buffer_before,
            buffer_after=buffer_after,
        )
        conflicts = (
            classify_recurring_conflicts(
                expand_candidate_recurrence(suggestion.start, search, recurrence), busy
            )
            if recurrence is not None
            else classify_conflicts(candidate, busy)
        )
        local_start = suggestion.start.astimezone(get_zone(zone)).replace(tzinfo=None)
        local_end = suggestion.end.astimezone(get_zone(zone)).replace(tzinfo=None)
        packed.append(
            {
                "start": local_start.isoformat(timespec="minutes"),
                "end": local_end.isoformat(timespec="minutes"),
                "timezone": zone,
                "optional_clash_count": suggestion.optional_conflicts,
                "travel_pressure": suggestion.travel_pressure_minutes,
                "conflicts": [
                    public_conflict(item, zone, resource_set)
                    for item in conflicts.conflicts
                    if item.severity is ConflictSeverity.WARNING
                ],
            }
        )
    return packed


def classify_exact_candidates(
    candidates: tuple[CandidateInterval, ...],
    *,
    busy: Sequence[BusyInterval],
    complete: bool,
    search: AvailabilitySearch,
    recurrence: object | None,
) -> tuple[object | None, list[object], int, tuple[str, int] | None]:
    if not candidates:
        conflicts = None
        count = 0
        revision = None
    elif len(candidates) > 1:
        conflicts = classify_recurring_conflicts(candidates, busy, complete=complete)
        count = len(candidates)
        revision = candidate_series_revision(candidates)
    else:
        candidate = candidates[0]
        from app.services.calendar.availability_core import Coverage

        conflicts = classify_conflicts(
            candidate,
            busy,
            coverage=Coverage(
                candidate.end if complete else candidate.start, complete
            ),
        )
        count = 1
        revision = None
    suggestions = (
        suggest_recurring_times(search, busy, recurrence)
        if recurrence is not None and complete
        else suggest_times(search, busy) if complete else []
    )
    return conflicts, suggestions, count, revision


def pack_availability_response(
    conflicts: object | None,
    *,
    alternatives: list[dict[str, object]],
    zone: str,
    resource_ids: Sequence[str],
    window_start: object,
    window_end: object,
    complete: bool,
    occurrence_count: int,
    token: str | None,
) -> dict[str, object]:
    resource_set = set(resource_ids)
    return {
        "conflicts": [
            public_conflict(item, zone, resource_set)
            for item in (conflicts.conflicts if conflicts is not None else ())
        ],
        "alternatives": alternatives,
        "checked_horizon": {
            "start": window_start,
            "end": window_end,
            "complete": complete,
            "occurrence_count": occurrence_count,
        },
        "conflict_acknowledgement_token": token,
    }


__all__ = [
    "classify_exact_candidates",
    "interval_source_ids",
    "pack_availability_response",
    "pack_alternatives",
    "prepare_exact_candidates",
    "stored_resource_busy_intervals",
    "validate_exclude",
]
