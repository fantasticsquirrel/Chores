from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, Sequence
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
)
from app.services.calendar.access import fail
from app.services.calendar.read_projection import (
    EventReadProjection,
    RangeReadProjection,
    fetch_event_read_projections,
    load_range_read_projection,
)
from app.services.calendar.recurrence import OccurrenceException
from app.services.calendar.schedule import ScheduleError, expand_occurrences


@dataclass(frozen=True)
class InternalOccurrence:
    event_id: str
    effective_event_id: str
    revision: int
    start_utc: datetime
    end_utc: datetime
    original_occurrence_key: str
    person_ids: tuple[str, ...]
    participant_ids: tuple[str, ...]
    resource_ids: tuple[str, ...]
    title: str | None
    can_reveal: bool
    share_busy: bool = True

    @property
    def starts_at(self) -> datetime:
        return self.start_utc

    @property
    def ends_at(self) -> datetime:
        return self.end_utc


def get_event_for_household(
    session: Session,
    *,
    household_id: int,
    event_id: str,
    include_deleted: bool = False,
) -> CalendarEvent:
    conditions = [CalendarEvent.id == event_id, CalendarEvent.household_id == household_id]
    if not include_deleted:
        conditions.append(CalendarEvent.deleted_at.is_(None))
    event = session.scalar(select(CalendarEvent).where(*conditions))
    if event is None:
        fail("not_found", "Event not found.", 404)
    return event


def fetch_household_events(
    session: Session,
    *,
    household_id: int,
    range_start: datetime,
    range_end: datetime,
    include_deleted: bool = False,
    include_cancelled: bool = False,
    person_ids: Sequence[str] | None = None,
    resource_ids: Sequence[str] | None = None,
    exclude_event_id: str | None = None,
    limit: int = 2001,
) -> list[EventReadProjection]:
    return fetch_event_read_projections(
        session,
        household_id=household_id,
        range_start=range_start,
        range_end=range_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
        person_ids=person_ids,
        resource_ids=resource_ids,
        exclude_event_id=exclude_event_id,
        limit=limit,
    )


def _event_adapter(event: EventReadProjection) -> SimpleNamespace:
    return SimpleNamespace(
        id=event.id,
        starts_at=event.start_utc.replace(tzinfo=event.start_utc.tzinfo or UTC),
        ends_at=event.end_utc.replace(tzinfo=event.end_utc.tzinfo or UTC),
        timezone=event.timezone,
        recurrence_timezone=event.timezone,
        recurrence_rule=event.recurrence_rule,
        all_day=event.all_day,
        start_local=event.start_local,
        start_offset_choice=event.start_offset_choice,
    )


def _aware_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC)


def _exception_adapter(
    event: EventReadProjection,
    row: Any,
    override: EventReadProjection | None,
) -> OccurrenceException:
    try:
        original = datetime.fromisoformat(row.original_occurrence_key)
    except ValueError:
        fail("service_unavailable", "Stored recurrence exception is invalid.", 503)
    if original.tzinfo is not None:
        fail("service_unavailable", "Stored recurrence exception is invalid.", 503)
    if row.action == "cancel":
        return OccurrenceException(original_start_local=original, cancelled=True)
    if row.action != "override" or override is None:
        fail("service_unavailable", "Stored recurrence exception is invalid.", 503)
    start = _aware_utc(override.start_utc)
    end = _aware_utc(override.end_utc)
    local_start = start.astimezone(ZoneInfo(event.timezone))
    return OccurrenceException(
        original_start_local=original,
        moved_start_local=local_start.replace(tzinfo=None),
        duration=end - start,
        fold=local_start.fold,
    )


def fetch_household_occurrences(
    session: Session,
    *,
    household_id: int,
    range_start: datetime,
    range_end: datetime,
    include_deleted: bool = False,
    include_cancelled: bool = False,
    person_ids: Sequence[str] | None = None,
    resource_ids: Sequence[str] | None = None,
    exclude_event_id: str | None = None,
    limit: int = 2001,
    projection: RangeReadProjection | None = None,
) -> list[InternalOccurrence]:
    projection = projection or load_range_read_projection(
        session,
        household_id=household_id,
        range_start=range_start,
        range_end=range_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
        person_ids=person_ids,
        resource_ids=resource_ids,
        exclude_event_id=exclude_event_id,
        limit=min(10001, max(limit + 1, 2001)),
    )
    events = [projection.events[event_id] for event_id in projection.root_event_ids]
    if len(events) > limit:
        fail("page_incomplete", "Calendar event coverage is incomplete.", 422)
    if not events:
        return []

    requested_resources = set(resource_ids or ()) if resource_ids else None
    result: list[InternalOccurrence] = []
    for event in events:
        exception_rows = projection.exceptions.get(event.id, ())
        if event.recurrence_rule is None and not exception_rows:
            expanded = [
                SimpleNamespace(
                    start_utc=_aware_utc(event.start_utc),
                    end_utc=_aware_utc(event.end_utc),
                    original_start_local=event.start_local_value,
                )
            ]
            override_by_key: dict[str, EventReadProjection] = {}
        else:
            override_by_key = {
                row.original_occurrence_key: projection.events[row.override_event_id]
                for row in exception_rows
                if row.override_event_id in projection.events
            }
            schedule_exceptions = [
                _exception_adapter(
                    event,
                    row,
                    projection.events.get(row.override_event_id or ""),
                )
                for row in exception_rows
            ]
            expansion_start = range_start
            for override in override_by_key.values():
                override_start = _aware_utc(override.start_utc)
                override_end = _aware_utc(override.end_utc)
                if override_start < range_end and override_end > range_start:
                    expansion_start = min(expansion_start, override_start)
            try:
                expanded = expand_occurrences(
                    event=_event_adapter(event),
                    range_start=expansion_start,
                    range_end=range_end,
                    exceptions=schedule_exceptions,
                )
            except ScheduleError as exc:
                fail(
                    "service_unavailable",
                    f"Stored recurrence cannot be expanded: {exc}",
                    503,
                )
        for occurrence in expanded:
            original = occurrence.original_start_local.isoformat(timespec="minutes")
            effective = override_by_key.get(original, event)
            if effective.deleted_at is not None and not include_deleted:
                continue
            if effective.status == "deleted" and not include_deleted:
                continue
            if effective.status == "cancelled" and not include_cancelled:
                continue
            start_utc = _aware_utc(
                effective.start_utc
                if effective is not event
                else occurrence.start_utc
            )
            end_utc = _aware_utc(
                effective.end_utc if effective is not event else occurrence.end_utc
            )
            if start_utc >= range_end or end_utc <= range_start:
                continue
            participant_rows = projection.participants.get(effective.id, ())
            participant_ids = tuple(row.member_id for row in participant_rows)
            responses = projection.occurrence_responses.get((event.id, original), {})
            legs = projection.transport_legs.get(effective.id, ())
            leg_driver_ids = {row.driver_member_id for row in legs} if legs else None
            people = tuple(
                row.member_id
                for row in participant_rows
                if responses.get(row.member_id, row.response) != "declined"
                and effective.busy_mode != "free"
                and row.role != "follower"
                and not (
                    row.role == "driver"
                    and leg_driver_ids is not None
                    and row.member_id in leg_driver_ids
                )
            )
            resources = tuple(
                row.resource_id
                for row in projection.reservations.get(effective.id, ())
            )
            if requested_resources is not None:
                resource_match = any(
                    resource in requested_resources for resource in resources
                ) or any(
                    resource in requested_resources
                    for leg in legs
                    for resource in leg.resource_ids
                )
                if not resource_match:
                    continue
            result.append(
                InternalOccurrence(
                    event_id=event.id,
                    effective_event_id=effective.id,
                    revision=event.version,
                    start_utc=start_utc,
                    end_utc=end_utc,
                    original_occurrence_key=original,
                    person_ids=people,
                    participant_ids=participant_ids,
                    resource_ids=resources,
                    title=effective.title,
                    can_reveal=True,
                )
            )
            if len(result) > limit:
                fail("page_incomplete", "Calendar occurrence coverage is incomplete.", 422)
    result.sort(key=lambda item: (item.start_utc, item.event_id, item.original_occurrence_key))
    return result


__all__ = [
    "InternalOccurrence",
    "fetch_household_events",
    "fetch_household_occurrences",
    "get_event_for_household",
]
