from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
import json
from types import SimpleNamespace
from typing import Any, Mapping, Sequence
from zoneinfo import ZoneInfo

from app.models.calendar import CalendarEvent, CalendarEventParticipant, CalendarEventResource, CalendarEventTransportLeg
from app.services.calendar.availability_core import CandidateInterval
from app.services.calendar.availability_adapter_support import shifted_local_interval
from app.services.calendar.schedule import ScheduleError, expand_occurrences, resolve_local_time


_USE_EVENT_EXCLUDE = object()


def _value(source: object, name: str, default: Any = None) -> Any:
    if isinstance(source, Mapping):
        return source.get(name, default)
    return getattr(source, name, default)


def _exact_schedule(time_value: object, recurrence: object | None) -> SimpleNamespace:
    zone_name = str(_value(time_value, "timezone"))
    all_day = bool(_value(time_value, "all_day"))
    start_value = _value(time_value, "start")
    end_value = _value(time_value, "end")
    if all_day:
        start_date = start_value if isinstance(start_value, date) else date.fromisoformat(start_value)
        end_date = end_value if isinstance(end_value, date) else date.fromisoformat(end_value)
        zone = ZoneInfo(zone_name)
        start_local = datetime.combine(start_date, time.min)
        end_local = datetime.combine(end_date, time.min)
        start_utc = start_local.replace(tzinfo=zone).astimezone(UTC)
        end_utc = end_local.replace(tzinfo=zone).astimezone(UTC)
    else:
        start_local = datetime.fromisoformat(str(start_value))
        end_local = datetime.fromisoformat(str(end_value))
        folds = {"earlier": 0, "later": 1}
        start_resolved = resolve_local_time(
            start_local,
            zone_name,
            fold=folds.get(_value(time_value, "start_offset_choice")),
            recurring=recurrence is not None,
        )
        end_resolved = resolve_local_time(
            end_local,
            zone_name,
            fold=folds.get(_value(time_value, "end_offset_choice")),
            recurring=recurrence is not None,
        )
        if start_resolved is None or end_resolved is None:
            raise ScheduleError("The proposed event starts in a nonexistent local time.")
        start_utc = start_resolved.astimezone(UTC)
        end_utc = end_resolved.astimezone(UTC)
    recurrence_rule = (
        recurrence.model_dump(mode="json")
        if hasattr(recurrence, "model_dump")
        else recurrence
    )
    return SimpleNamespace(
        id=None,
        starts_at=start_utc,
        ends_at=end_utc,
        timezone=zone_name,
        recurrence_timezone=zone_name,
        recurrence_rule=recurrence_rule,
        all_day=all_day,
        start_local=start_local,
    )


def build_exact_candidates(
    *,
    time_value: object,
    recurrence: object | None,
    required_member_ids: Sequence[str],
    optional_member_ids: Sequence[str],
    transport_legs: Sequence[object],
    resource_reservations: Sequence[object],
    busy_mode: str = "busy",
    exclude_event_id: str | None = None,
) -> tuple[CandidateInterval, ...]:
    """Build the exact intervals used by preview and the persisted write path."""

    if busy_mode == "free":
        return ()
    adapter = _exact_schedule(time_value, recurrence)
    occurrences = [
        SimpleNamespace(
            start_utc=adapter.starts_at,
            end_utc=adapter.ends_at,
            start_local=adapter.start_local,
        )
    ]
    if adapter.recurrence_rule:
        occurrences = list(
            expand_occurrences(
                event=adapter,
                range_start=adapter.starts_at,
                range_end=adapter.starts_at + timedelta(days=90),
                exceptions=(),
            )
        )[:100]
    required = tuple(dict.fromkeys(required_member_ids))
    optional = tuple(
        member_id
        for member_id in dict.fromkeys(optional_member_ids)
        if member_id not in set(required)
    )
    candidates: list[CandidateInterval] = []
    for occurrence in occurrences:
        if required or optional:
            candidates.append(
                CandidateInterval(
                    occurrence.start_utc,
                    occurrence.end_utc,
                    required,
                    optional,
                    (),
                    exclude_event_id,
                )
            )
        for reservation in resource_reservations:
            start, end = shifted_local_interval(
                event_local_start=adapter.start_local,
                occurrence_local_start=occurrence.start_local,
                interval_start=str(_value(reservation, "start", _value(reservation, "start_local"))),
                interval_end=str(_value(reservation, "end", _value(reservation, "end_local"))),
                zone=str(_value(reservation, "timezone")),
            )
            candidates.append(
                CandidateInterval(
                    start,
                    end,
                    resource_ids=(str(_value(reservation, "resource_id")),),
                    exclude_event_id=exclude_event_id,
                )
            )
        for leg in transport_legs:
            start, end = shifted_local_interval(
                event_local_start=adapter.start_local,
                occurrence_local_start=occurrence.start_local,
                interval_start=str(_value(leg, "start", _value(leg, "start_local"))),
                interval_end=str(_value(leg, "end", _value(leg, "end_local"))),
                zone=str(_value(leg, "timezone")),
                offset_choice=_value(leg, "offset_choice"),
            )
            raw_resources = _value(leg, "resource_ids", None)
            if raw_resources is None:
                raw_resources = json.loads(str(_value(leg, "resource_ids_json", "[]")))
            candidates.append(
                CandidateInterval(
                    start,
                    end,
                    required_subject_ids=(str(_value(leg, "driver_member_id")),),
                    resource_ids=tuple(raw_resources),
                    exclude_event_id=exclude_event_id,
                )
            )
    return tuple(
        sorted(
            candidates,
            key=lambda item: (
                item.start,
                item.end,
                item.required_subject_ids,
                item.optional_subject_ids,
                item.resource_ids,
            ),
        )
    )


def _schedule_adapter(
    event: CalendarEvent,
    participants: list[CalendarEventParticipant],
    resources: list[CalendarEventResource],
    transport_legs: list[CalendarEventTransportLeg],
):
    participant_subjects = [
        SimpleNamespace(person_id=row.member_id, role=row.role) for row in participants
    ]
    participant_ids = {row.member_id for row in participants}
    participant_subjects.extend(
        SimpleNamespace(person_id=member_id, role="driver")
        for member_id in dict.fromkeys(
            row.driver_member_id
            for row in transport_legs
            if row.driver_member_id not in participant_ids
        )
    )
    return SimpleNamespace(
        # Detached occurrence overrides are projected through their root series;
        # exclude that root during recheck so an override never conflicts with
        # the occurrence it is replacing.
        id=event.series_parent_id or event.id,
        starts_at=event.start_utc.replace(tzinfo=event.start_utc.tzinfo or UTC),
        ends_at=event.end_utc.replace(tzinfo=event.end_utc.tzinfo or UTC),
        timezone=event.timezone,
        recurrence_timezone=event.timezone,
        recurrence_rule=json.loads(event.recurrence_json) if event.recurrence_json else None,
        all_day=event.all_day,
        participants=participant_subjects if event.busy_mode != "free" else [],
        resources=[SimpleNamespace(resource_id=row.resource_id) for row in resources],
    )


def build_write_candidates(
    event: CalendarEvent,
    participants: list[CalendarEventParticipant],
    resources: list[CalendarEventResource],
    transport_legs: list[CalendarEventTransportLeg],
    *,
    exclude_event_id: str | None | object = _USE_EVENT_EXCLUDE,
) -> tuple[CandidateInterval, ...]:
    leg_driver_ids = {row.driver_member_id for row in transport_legs}
    required = tuple(
        row.member_id
        for row in participants
        if row.role not in {"optional", "follower"}
        and not (row.role == "driver" and row.member_id in leg_driver_ids)
    )
    optional = tuple(
        row.member_id for row in participants if row.role in {"optional", "follower"}
    )
    time_value = {
        "all_day": event.all_day,
        "start": event.start_local,
        "end": event.end_local,
        "timezone": event.timezone,
        "start_offset_choice": event.start_offset_choice,
        "end_offset_choice": event.end_offset_choice,
    }
    effective_exclude = (
        event.series_parent_id or event.id
        if exclude_event_id is _USE_EVENT_EXCLUDE
        else exclude_event_id
    )
    return build_exact_candidates(
        time_value=time_value,
        recurrence=json.loads(event.recurrence_json) if event.recurrence_json else None,
        required_member_ids=required,
        optional_member_ids=optional,
        transport_legs=transport_legs,
        resource_reservations=resources,
        busy_mode=event.busy_mode,
        exclude_event_id=effective_exclude if isinstance(effective_exclude, str) else None,
    )


def build_preview_candidates(
    event: CalendarEvent,
    participants: list[CalendarEventParticipant],
    resources: list[CalendarEventResource],
    transport_legs: list[CalendarEventTransportLeg],
) -> tuple[CandidateInterval, ...]:
    adapter = _schedule_adapter(event, participants, resources, transport_legs)
    if not adapter.participants and not resources:
        return ()
    required = tuple(
        row.person_id
        for row in adapter.participants
        if row.role not in {"optional", "follower"}
    )
    optional = tuple(
        row.person_id
        for row in adapter.participants
        if row.role in {"optional", "follower"}
    )
    bounds = [(adapter.starts_at, adapter.ends_at)]
    if adapter.recurrence_rule:
        bounds = [
            (item.start_utc, item.end_utc)
            for item in expand_occurrences(
                event=adapter,
                range_start=adapter.starts_at,
                range_end=adapter.starts_at + timedelta(days=90),
                exceptions=(),
            )
        ][:100]
    return tuple(
        CandidateInterval(
            start,
            end,
            required,
            optional,
            tuple(row.resource_id for row in resources),
            adapter.id,
        )
        for start, end in bounds
    )

__all__ = ["build_exact_candidates", "build_preview_candidates", "build_write_candidates"]
