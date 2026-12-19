"""Busy-interval and exact-occurrence helpers for Calendar scheduling."""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
import json
from typing import Any, Sequence
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventTransportLeg,
    CalendarRecurrenceException,
)
from app.services.calendar.access import fail
from app.services.calendar.read_occurrences import (
    InternalOccurrence,
    fetch_household_occurrences,
)
from app.services.calendar.schedule import ScheduleError, resolve_local_time


def _group(rows: Sequence[Any]) -> dict[str, list[Any]]:
    result: dict[str, list[Any]] = defaultdict(list)
    for row in rows:
        result[row.event_id].append(row)
    return result


def _local_shift(event: CalendarEvent, occurrence: InternalOccurrence) -> timedelta:
    event_day = (
        datetime.fromisoformat(event.start_local).date()
        if not event.all_day
        else date.fromisoformat(event.start_local)
    )
    occurrence_day = occurrence.start_utc.astimezone(ZoneInfo(event.timezone)).date()
    return occurrence_day - event_day


def fetch_household_busy_occurrences(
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
) -> list[InternalOccurrence]:
    all_base = fetch_household_occurrences(
        session,
        household_id=household_id,
        range_start=range_start,
        range_end=range_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
        exclude_event_id=exclude_event_id,
        limit=limit,
    )
    requested_people = set(person_ids or ())
    requested_resources = set(resource_ids or ())
    effective_ids = {row.effective_event_id for row in all_base}
    events = {
        row.id: row
        for row in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == household_id,
                CalendarEvent.id.in_(effective_ids or {""}),
            )
        )
    }
    legs_by_event = _group(
        list(
            session.scalars(
                select(CalendarEventTransportLeg).where(
                    CalendarEventTransportLeg.household_id == household_id,
                    CalendarEventTransportLeg.event_id.in_(effective_ids or {""}),
                )
            )
        )
    )
    rows = [
        row
        for row in all_base
        if not requested_people
        and not requested_resources
        or requested_people.intersection(row.person_ids)
        or requested_resources.intersection(row.resource_ids)
    ]
    for occurrence in all_base:
        effective = events[occurrence.effective_event_id]
        day_shift = _local_shift(effective, occurrence)
        for leg in legs_by_event.get(effective.id, ()):
            leg_resources = tuple(json.loads(leg.resource_ids_json))
            if requested_people and leg.driver_member_id not in requested_people:
                if not requested_resources.intersection(leg_resources):
                    continue
            elif requested_resources and not requested_resources.intersection(leg_resources):
                if not requested_people:
                    continue
            fold = {"earlier": 0, "later": 1}.get(leg.offset_choice)
            try:
                start = resolve_local_time(
                    datetime.fromisoformat(leg.start_local) + day_shift,
                    leg.timezone,
                    fold=fold,
                    recurring=True,
                )
                end = resolve_local_time(
                    datetime.fromisoformat(leg.end_local) + day_shift,
                    leg.timezone,
                    fold=fold,
                    recurring=True,
                )
            except ScheduleError:
                continue
            if start is None or end is None:
                continue
            start_utc, end_utc = start.astimezone(UTC), end.astimezone(UTC)
            if start_utc >= range_end or end_utc <= range_start:
                continue
            rows.append(
                InternalOccurrence(
                    **{
                        **occurrence.__dict__,
                        "start_utc": start_utc,
                        "end_utc": end_utc,
                        "original_occurrence_key": (
                            f"{occurrence.original_occurrence_key}:transport:{leg.id}"
                        ),
                        "person_ids": (leg.driver_member_id,),
                        "participant_ids": (),
                        "resource_ids": leg_resources,
                    }
                )
            )
            if len(rows) > limit:
                fail("page_incomplete", "Calendar busy coverage is incomplete.", 422)
    rows.sort(key=lambda item: (item.start_utc, item.event_id, item.original_occurrence_key))
    return rows


def find_event_occurrence(
    session: Session, *, event: CalendarEvent, original_occurrence_key: str
) -> InternalOccurrence:
    try:
        local_value = datetime.fromisoformat(original_occurrence_key)
        if local_value.tzinfo is not None:
            raise ValueError
    except ValueError:
        fail("validation_error", "Original occurrence key is invalid.", 422)
    zone = ZoneInfo(event.timezone)
    anchors = [local_value.replace(tzinfo=zone).astimezone(UTC)]
    exception = session.scalar(
        select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == event.id,
            CalendarRecurrenceException.household_id == event.household_id,
            CalendarRecurrenceException.original_occurrence_key == original_occurrence_key,
        )
    )
    if exception is not None and exception.override_event_id is not None:
        override = session.get(CalendarEvent, exception.override_event_id)
        if override is not None:
            anchors.extend(
                (
                    override.start_utc.replace(tzinfo=override.start_utc.tzinfo or UTC),
                    override.end_utc.replace(tzinfo=override.end_utc.tzinfo or UTC),
                )
            )
    rows = fetch_household_busy_occurrences(
        session,
        household_id=event.household_id,
        range_start=min(anchors) - timedelta(days=1),
        range_end=max(anchors) + timedelta(days=1),
        include_deleted=event.deleted_at is not None,
        include_cancelled=True,
        limit=2001,
    )
    occurrence = next(
        (
            row
            for row in rows
            if row.event_id == event.id
            and row.original_occurrence_key == original_occurrence_key
        ),
        None,
    )
    if occurrence is None:
        fail("not_found", "Event occurrence not found.", 404)
    return occurrence


__all__ = ["fetch_household_busy_occurrences", "find_event_occurrence"]
