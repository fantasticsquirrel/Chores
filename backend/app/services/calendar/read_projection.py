"""Narrow, request-local SQL projection for Calendar range reads."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
import json
from typing import Any, Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarRecurrenceException,
)
from app.services.calendar.access import fail
from app.services.calendar.read_bounded_range import (
    EmptyProjectionRelationsProof,
    projection_relations_proven_empty,
    range_root_statement,
)


@dataclass(frozen=True)
class EventReadProjection:
    id: str
    household_id: int
    created_by_member_id: str
    organizer_member_id: str
    scope: str
    title: str
    description: str | None
    place: str | None
    color: str | None
    tags_json: str
    status: str
    busy_mode: str
    all_day: bool
    start_local: str
    end_local: str
    timezone: str
    start_offset_choice: str | None
    end_offset_choice: str | None
    start_utc: datetime
    end_utc: datetime
    recurrence_json: str | None
    school_link_json: str | None
    version: int
    deleted_at: datetime | None
    tags: tuple[str, ...]
    recurrence_rule: dict[str, Any] | None
    start_local_value: datetime


@dataclass(frozen=True)
class ExceptionReadProjection:
    event_id: str
    original_occurrence_key: str
    action: str
    override_event_id: str | None


@dataclass(frozen=True)
class ParticipantReadProjection:
    event_id: str
    member_id: str
    role: str
    response: str


@dataclass(frozen=True)
class ReservationReadProjection:
    event_id: str
    resource_id: str
    start_local: str
    end_local: str
    timezone: str


@dataclass(frozen=True)
class TransportReadProjection:
    id: str
    event_id: str
    driver_member_id: str
    start_local: str
    end_local: str
    timezone: str
    offset_choice: str | None
    resource_ids_json: str
    resource_ids: tuple[str, ...]


@dataclass(frozen=True)
class RangeReadProjection:
    household_id: int
    range_start: datetime
    range_end: datetime
    root_event_ids: tuple[str, ...]
    events: dict[str, EventReadProjection]
    exceptions: dict[str, tuple[ExceptionReadProjection, ...]]
    participants: dict[str, tuple[ParticipantReadProjection, ...]]
    reservations: dict[str, tuple[ReservationReadProjection, ...]]
    transport_legs: dict[str, tuple[TransportReadProjection, ...]]
    occurrence_responses: dict[tuple[str, str], dict[str, str]]
    grants: dict[str, set[str]]


_EVENT_COLUMNS = (
    CalendarEvent.id,
    CalendarEvent.household_id,
    CalendarEvent.created_by_member_id,
    CalendarEvent.organizer_member_id,
    CalendarEvent.scope,
    CalendarEvent.title,
    CalendarEvent.description,
    CalendarEvent.place,
    CalendarEvent.color,
    CalendarEvent.tags_json,
    CalendarEvent.status,
    CalendarEvent.busy_mode,
    CalendarEvent.all_day,
    CalendarEvent.start_local,
    CalendarEvent.end_local,
    CalendarEvent.timezone,
    CalendarEvent.start_offset_choice,
    CalendarEvent.end_offset_choice,
    CalendarEvent.start_utc,
    CalendarEvent.end_utc,
    CalendarEvent.recurrence_json,
    CalendarEvent.school_link_json,
    CalendarEvent.version,
    CalendarEvent.deleted_at,
)


def _event_from_row(row: Sequence[Any]) -> EventReadProjection:
    tags_json = row[9]
    recurrence_json = row[20]
    try:
        tags = json.loads(tags_json)
        recurrence_rule = json.loads(recurrence_json) if recurrence_json else None
        start_local_value = datetime.fromisoformat(row[13])
        end_local_value = datetime.fromisoformat(row[14])
        ZoneInfo(row[15])
    except (TypeError, ValueError, json.JSONDecodeError, ZoneInfoNotFoundError):
        fail("service_unavailable", "Stored Calendar event data is invalid.", 503)
    if start_local_value.tzinfo is not None or end_local_value.tzinfo is not None:
        fail("service_unavailable", "Stored Calendar event data is invalid.", 503)
    if row[16] not in {None, "earlier", "later"} or row[17] not in {
        None,
        "earlier",
        "later",
    }:
        fail("service_unavailable", "Stored Calendar event data is invalid.", 503)
    if not isinstance(tags, list) or any(not isinstance(value, str) for value in tags):
        fail("service_unavailable", "Stored Calendar event data is invalid.", 503)
    if recurrence_rule is not None and not isinstance(recurrence_rule, dict):
        fail("service_unavailable", "Stored Calendar recurrence is invalid.", 503)
    if row[19] - row[18] > timedelta(days=367):
        fail("service_unavailable", "Stored Calendar event interval is invalid.", 503)
    return EventReadProjection(
        *row,
        tags=tuple(tags),
        recurrence_rule=recurrence_rule,
        start_local_value=start_local_value,
    )


def fetch_event_read_projections(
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
    if range_start >= range_end or limit < 1 or limit > 10001:
        fail("validation_error", "Invalid internal Calendar range.", 422)
    statement = range_root_statement(
        *_EVENT_COLUMNS,
        household_id=household_id,
        range_start=range_start,
        range_end=range_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
        person_ids=person_ids,
        resource_ids=resource_ids,
        exclude_event_id=exclude_event_id,
    )
    rows = session.execute(
        statement.order_by(CalendarEvent.start_utc, CalendarEvent.id).limit(limit)
    )
    return [_event_from_row(tuple(row)) for row in rows]


def _group(rows: Sequence[Any]) -> dict[str, tuple[Any, ...]]:
    grouped: dict[str, list[Any]] = defaultdict(list)
    for row in rows:
        grouped[row.event_id].append(row)
    return {key: tuple(value) for key, value in grouped.items()}


def load_range_read_projection(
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
    include_grants: bool = False,
    selection_range_start: datetime | None = None,
    selection_range_end: datetime | None = None,
    empty_relations_proof: EmptyProjectionRelationsProof | None = None,
) -> RangeReadProjection:
    physical_start = selection_range_start or range_start
    physical_end = selection_range_end or range_end
    roots = fetch_event_read_projections(
        session,
        household_id=household_id,
        range_start=physical_start,
        range_end=physical_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
        person_ids=person_ids,
        resource_ids=resource_ids,
        exclude_event_id=exclude_event_id,
        limit=limit,
    )
    if len(roots) > limit - 1:
        fail("page_incomplete", "Calendar event coverage is incomplete.", 422)
    root_ids = tuple(row.id for row in roots)
    if not root_ids:
        return RangeReadProjection(
            household_id,
            range_start,
            range_end,
            (),
            {},
            {},
            {},
            {},
            {},
            {},
            {},
        )

    omit_empty_relations = projection_relations_proven_empty(
        session,
        proof=empty_relations_proof,
        household_id=household_id,
        source_range_start=range_start,
        source_range_end=range_end,
        selection_range_start=physical_start,
        selection_range_end=physical_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
        person_ids=person_ids,
        resource_ids=resource_ids,
        exclude_event_id=exclude_event_id,
    )
    exception_rows = []
    if not omit_empty_relations:
        exception_rows = [
            ExceptionReadProjection(*row)
            for row in session.execute(
                select(
                    CalendarRecurrenceException.event_id,
                    CalendarRecurrenceException.original_occurrence_key,
                    CalendarRecurrenceException.action,
                    CalendarRecurrenceException.override_event_id,
                ).where(
                    CalendarRecurrenceException.household_id == household_id,
                    CalendarRecurrenceException.event_id.in_(root_ids),
                )
            )
        ]
    override_ids = tuple(
        row.override_event_id for row in exception_rows if row.override_event_id is not None
    )
    overrides = []
    if override_ids:
        overrides = [
            _event_from_row(tuple(row))
            for row in session.execute(
                select(*_EVENT_COLUMNS).where(
                    CalendarEvent.household_id == household_id,
                    CalendarEvent.id.in_(override_ids),
                )
            )
        ]
    events = {row.id: row for row in (*roots, *overrides)}
    related_ids = tuple(events)

    participants = [
        ParticipantReadProjection(*row)
        for row in session.execute(
            select(
                CalendarEventParticipant.event_id,
                CalendarEventParticipant.member_id,
                CalendarEventParticipant.role,
                CalendarEventParticipant.response,
            ).where(
                CalendarEventParticipant.household_id == household_id,
                CalendarEventParticipant.event_id.in_(related_ids),
            )
        )
    ]
    reservations = []
    if not omit_empty_relations:
        reservations = [
            ReservationReadProjection(*row)
            for row in session.execute(
                select(
                    CalendarEventResource.event_id,
                    CalendarEventResource.resource_id,
                    CalendarEventResource.start_local,
                    CalendarEventResource.end_local,
                    CalendarEventResource.timezone,
                ).where(
                    CalendarEventResource.household_id == household_id,
                    CalendarEventResource.event_id.in_(related_ids),
                )
            )
        ]
    transport_legs = []
    if not omit_empty_relations:
        for row in session.execute(
            select(
                CalendarEventTransportLeg.id,
                CalendarEventTransportLeg.event_id,
                CalendarEventTransportLeg.driver_member_id,
                CalendarEventTransportLeg.start_local,
                CalendarEventTransportLeg.end_local,
                CalendarEventTransportLeg.timezone,
                CalendarEventTransportLeg.offset_choice,
                CalendarEventTransportLeg.resource_ids_json,
            ).where(
                CalendarEventTransportLeg.household_id == household_id,
                CalendarEventTransportLeg.event_id.in_(related_ids),
            )
        ):
            try:
                resource_values = json.loads(row[7])
            except (TypeError, json.JSONDecodeError):
                fail(
                    "service_unavailable",
                    "Stored Calendar transport data is invalid.",
                    503,
                )
            if not isinstance(resource_values, list) or any(
                not isinstance(value, str) for value in resource_values
            ):
                fail(
                    "service_unavailable",
                    "Stored Calendar transport data is invalid.",
                    503,
                )
            transport_legs.append(
                TransportReadProjection(*row, resource_ids=tuple(resource_values))
            )
    occurrence_responses: dict[tuple[str, str], dict[str, str]] = defaultdict(dict)
    for event_id, occurrence_key, member_id, response in session.execute(
        select(
            CalendarEventOccurrenceResponse.event_id,
            CalendarEventOccurrenceResponse.original_occurrence_key,
            CalendarEventOccurrenceResponse.member_id,
            CalendarEventOccurrenceResponse.response,
        ).where(
            CalendarEventOccurrenceResponse.household_id == household_id,
            CalendarEventOccurrenceResponse.event_id.in_(root_ids),
        )
    ):
        occurrence_responses[(event_id, occurrence_key)][member_id] = response
    grants: dict[str, set[str]] = defaultdict(set)
    if include_grants:
        for event_id, member_id in session.execute(
            select(CalendarEventGrant.event_id, CalendarEventGrant.member_id).where(
                CalendarEventGrant.household_id == household_id,
                CalendarEventGrant.event_id.in_(related_ids),
            )
        ):
            grants[event_id].add(member_id)
    return RangeReadProjection(
        household_id=household_id,
        range_start=range_start,
        range_end=range_end,
        root_event_ids=root_ids,
        events=events,
        exceptions=_group(exception_rows),
        participants=_group(participants),
        reservations=_group(reservations),
        transport_legs=_group(transport_legs),
        occurrence_responses=dict(occurrence_responses),
        grants=dict(grants),
    )


__all__ = [
    "EventReadProjection",
    "RangeReadProjection",
    "fetch_event_read_projections",
    "load_range_read_projection",
]
