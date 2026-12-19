"""Bounded effective-instance loading for Calendar availability previews."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
import json
from typing import Sequence

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import aliased

from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.services.calendar.availability_adapter_support import (
    aware_utc,
    shifted_local_interval,
)
from app.services.calendar.availability_core import BusyInterval, ConflictSeverity
from app.services.calendar.recurrence import OccurrenceException, expand_event_recurrence
from app.services.calendar.schedule import ScheduleError, ScheduleLimitError, get_zone


@dataclass(frozen=True, slots=True)
class EffectiveBusyProjection:
    busy: list[BusyInterval]
    complete: bool
    occurrence_count: int
    source_revisions: dict[str, int]


def _root_events(
    session: object,
    *,
    household_id: int,
    inspection_start: datetime,
    inspection_end: datetime,
    buffer_before: timedelta,
    buffer_after: timedelta,
    related_interval_ids: set[str],
    exclude_event_id: str | None,
) -> tuple[list[CalendarEvent], bool]:
    override_ids = select(CalendarRecurrenceException.override_event_id).where(
        CalendarRecurrenceException.household_id == household_id,
        CalendarRecurrenceException.override_event_id.is_not(None),
    )
    moved = aliased(CalendarEvent)
    moved_roots = (
        select(CalendarRecurrenceException.event_id)
        .join(
            moved,
            and_(
                moved.id == CalendarRecurrenceException.override_event_id,
                moved.household_id == CalendarRecurrenceException.household_id,
            ),
        )
        .where(
            CalendarRecurrenceException.household_id == household_id,
            CalendarRecurrenceException.action == "override",
            moved.start_utc < inspection_end + buffer_after,
            moved.end_utc > inspection_start - buffer_before,
        )
    )
    related_roots = select(CalendarRecurrenceException.event_id).where(
        CalendarRecurrenceException.household_id == household_id,
        CalendarRecurrenceException.override_event_id.in_(
            tuple(related_interval_ids) or ("",)
        ),
    )
    statement = (
        select(CalendarEvent)
        .where(
            CalendarEvent.household_id == household_id,
            CalendarEvent.status.in_(("confirmed", "tentative")),
            CalendarEvent.busy_mode != "free",
            CalendarEvent.deleted_at.is_(None),
            CalendarEvent.id.not_in(override_ids),
            or_(
                CalendarEvent.recurrence_json.is_not(None),
                and_(
                    CalendarEvent.start_utc < inspection_end + buffer_after,
                    CalendarEvent.end_utc > inspection_start - buffer_before,
                ),
                CalendarEvent.id.in_(tuple(related_interval_ids) or ("",)),
                CalendarEvent.id.in_(moved_roots),
                CalendarEvent.id.in_(related_roots),
            ),
        )
        .order_by(CalendarEvent.start_utc, CalendarEvent.id)
        .limit(2001)
    )
    if exclude_event_id is not None:
        statement = statement.where(CalendarEvent.id != exclude_event_id)
    rows = list(session.scalars(statement))
    return rows[:2000], len(rows) <= 2000


def _group(rows: Sequence[object]) -> dict[str, list[object]]:
    grouped: dict[str, list[object]] = defaultdict(list)
    for row in rows:
        grouped[row.event_id].append(row)
    return grouped


def _exception_data(
    roots: Sequence[CalendarEvent],
    rows: Sequence[CalendarRecurrenceException],
    overrides: dict[str, CalendarEvent],
) -> tuple[
    dict[str, list[OccurrenceException]],
    dict[tuple[str, str], CalendarEvent],
    dict[str, set[str]],
    set[str],
]:
    roots_by_id = {event.id: event for event in roots}
    exceptions: dict[str, list[OccurrenceException]] = defaultdict(list)
    effective_by_key: dict[tuple[str, str], CalendarEvent] = {}
    effective_ids: dict[str, set[str]] = {
        event.id: {event.id} for event in roots
    }
    invalid_roots: set[str] = set()
    for row in rows:
        root = roots_by_id.get(row.event_id)
        if root is None:
            continue
        try:
            original = datetime.fromisoformat(row.original_occurrence_key)
            if original.tzinfo is not None:
                raise ValueError
            if row.action == "cancel":
                item = OccurrenceException(original, cancelled=True)
            else:
                override = overrides.get(row.override_event_id or "")
                if row.action != "override" or override is None:
                    raise ValueError
                start = aware_utc(override.start_utc)
                end = aware_utc(override.end_utc)
                local_start = start.astimezone(get_zone(root.timezone))
                item = OccurrenceException(
                    original,
                    moved_start_local=local_start.replace(tzinfo=None),
                    duration=end - start,
                    fold=local_start.fold,
                )
                effective_by_key[(root.id, row.original_occurrence_key)] = override
                effective_ids[root.id].add(override.id)
            exceptions[root.id].append(item)
        except (ScheduleError, TypeError, ValueError):
            invalid_roots.add(root.id)
    return exceptions, effective_by_key, effective_ids, invalid_roots


def load_effective_busy_projection(
    session: object,
    *,
    household_id: int,
    actor_member_id: str,
    requested_member_ids: Sequence[str],
    requested_resource_ids: Sequence[str],
    inspection_start: datetime,
    inspection_end: datetime,
    buffer_before: timedelta,
    buffer_after: timedelta,
    related_interval_ids: set[str],
    exclude_event_id: str | None,
) -> EffectiveBusyProjection:
    roots, complete = _root_events(
        session,
        household_id=household_id,
        inspection_start=inspection_start,
        inspection_end=inspection_end,
        buffer_before=buffer_before,
        buffer_after=buffer_after,
        related_interval_ids=related_interval_ids,
        exclude_event_id=exclude_event_id,
    )
    if not roots:
        return EffectiveBusyProjection([], complete, 0, {})
    root_ids = tuple(event.id for event in roots)
    exception_rows = list(
        session.scalars(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.household_id == household_id,
                CalendarRecurrenceException.event_id.in_(root_ids),
            )
        )
    )
    override_ids = {
        row.override_event_id for row in exception_rows if row.override_event_id
    }
    overrides = {
        event.id: event
        for event in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == household_id,
                CalendarEvent.id.in_(override_ids or {""}),
            )
        )
    }
    exceptions, effective_by_key, effective_ids, invalid_roots = _exception_data(
        roots, exception_rows, overrides
    )
    if invalid_roots:
        complete = False
    related_ids = tuple(root_ids) + tuple(overrides)
    participants = _group(
        list(
            session.scalars(
                select(CalendarEventParticipant).where(
                    CalendarEventParticipant.household_id == household_id,
                    CalendarEventParticipant.event_id.in_(related_ids),
                )
            )
        )
    )
    reservations = _group(
        list(
            session.scalars(
                select(CalendarEventResource).where(
                    CalendarEventResource.household_id == household_id,
                    CalendarEventResource.event_id.in_(related_ids),
                )
            )
        )
    )
    legs = _group(
        list(
            session.scalars(
                select(CalendarEventTransportLeg).where(
                    CalendarEventTransportLeg.household_id == household_id,
                    CalendarEventTransportLeg.event_id.in_(related_ids),
                )
            )
        )
    )
    responses: dict[tuple[str, str], dict[str, str]] = defaultdict(dict)
    for row in session.scalars(
        select(CalendarEventOccurrenceResponse).where(
            CalendarEventOccurrenceResponse.household_id == household_id,
            CalendarEventOccurrenceResponse.event_id.in_(root_ids),
        )
    ):
        responses[(row.event_id, row.original_occurrence_key)][row.member_id] = (
            row.response
        )
    creator_ids = {event.created_by_member_id for event in (*roots, *overrides.values())}
    creator_kinds = {
        member_id: kind
        for member_id, kind in session.execute(
            select(CalendarMember.id, CalendarMember.kind).where(
                CalendarMember.household_id == household_id,
                CalendarMember.id.in_(creator_ids),
            )
        )
    }
    parsed_leg_resources: dict[str, tuple[str, ...]] = {}
    for event_legs in legs.values():
        for leg in event_legs:
            try:
                values = json.loads(leg.resource_ids_json)
                if not isinstance(values, list) or any(
                    not isinstance(value, str) for value in values
                ):
                    raise ValueError
                parsed_leg_resources[leg.id] = tuple(values)
            except (TypeError, ValueError, json.JSONDecodeError):
                complete = False

    wanted_members = set(requested_member_ids)
    wanted_resources = set(requested_resource_ids)
    busy: list[BusyInterval] = []
    revisions: dict[str, int] = {}
    occurrence_count = 0
    for root in roots:
        if root.id in invalid_roots:
            continue
        relevant = False
        for effective_id in effective_ids[root.id]:
            if any(
                row.member_id in wanted_members
                for row in participants.get(effective_id, ())
            ) or any(
                row.resource_id in wanted_resources
                for row in reservations.get(effective_id, ())
            ) or any(
                row.driver_member_id in wanted_members
                or bool(
                    wanted_resources.intersection(
                        parsed_leg_resources.get(row.id, ())
                    )
                )
                for row in legs.get(effective_id, ())
            ):
                relevant = True
                break
        if not relevant:
            continue
        normalized = {
            "start_utc": aware_utc(root.start_utc),
            "end_utc": aware_utc(root.end_utc),
            "start_local": root.start_local,
            "timezone": root.timezone,
            "start_offset_choice": root.start_offset_choice,
            "all_day": root.all_day,
            "recurrence_json": root.recurrence_json,
        }
        expand_start = inspection_start - buffer_before - timedelta(days=1)
        expand_end = inspection_end + buffer_after + timedelta(days=1)
        for effective_id in effective_ids[root.id] - {root.id}:
            override = overrides[effective_id]
            override_start = aware_utc(override.start_utc)
            override_end = aware_utc(override.end_utc)
            if override_start < expand_end and override_end > expand_start:
                expand_start = min(expand_start, override_start)
        try:
            occurrences = expand_event_recurrence(
                event=normalized,
                window_start=expand_start,
                window_end=expand_end,
                exceptions=exceptions.get(root.id, ()),
            )
        except (ScheduleError, ScheduleLimitError):
            complete = False
            continue
        occurrence_count += len(occurrences)
        if occurrence_count > 2000:
            complete = False
            break
        if root.recurrence_json is not None:
            revisions[root.id] = root.version
        for occurrence in occurrences:
            key = occurrence.original_start_local.isoformat(timespec="minutes")
            effective = effective_by_key.get((root.id, key), root)
            if (
                effective.deleted_at is not None
                or effective.status not in {"confirmed", "tentative"}
                or effective.busy_mode == "free"
            ):
                continue
            start = (
                aware_utc(effective.start_utc)
                if effective is not root
                else occurrence.start_utc
            )
            end = (
                aware_utc(effective.end_utc)
                if effective is not root
                else occurrence.end_utc
            )
            if start >= inspection_end + buffer_after or end <= inspection_start - buffer_before:
                continue
            effective_participants = participants.get(effective.id, ())
            effective_legs = legs.get(effective.id, ())
            leg_drivers = {leg.driver_member_id for leg in effective_legs}
            occurrence_responses = responses.get((root.id, key), {})
            for participant in effective_participants:
                response = occurrence_responses.get(
                    participant.member_id, participant.response
                )
                if (
                    participant.member_id not in wanted_members
                    or response == "declined"
                    or participant.role == "follower"
                    or (
                        participant.role == "driver"
                        and participant.member_id in leg_drivers
                    )
                ):
                    continue
                severity = ConflictSeverity.BLOCKING
                if (
                    effective.status == "tentative"
                    or effective.busy_mode == "tentative"
                    or response == "maybe"
                    or (participant.role == "optional" and response != "going")
                ):
                    severity = ConflictSeverity.WARNING
                private_other_parent = (
                    effective.scope == "personal"
                    and creator_kinds.get(effective.created_by_member_id) == "parent"
                    and effective.created_by_member_id != actor_member_id
                )
                busy.append(
                    BusyInterval(
                        start,
                        end,
                        participant.member_id,
                        severity,
                        reveal_details=False,
                        share_busy=not private_other_parent,
                        source_id=root.id,
                        source_revision=root.version,
                        reason=(
                            "tentative"
                            if severity is ConflictSeverity.WARNING
                            else "busy"
                        ),
                    )
                )
            occurrence_local = start.astimezone(
                get_zone(effective.timezone)
            ).replace(tzinfo=None)
            event_local = datetime.fromisoformat(effective.start_local)
            for reservation in reservations.get(effective.id, ()):
                if reservation.resource_id not in wanted_resources:
                    continue
                try:
                    interval_start, interval_end = shifted_local_interval(
                        event_local_start=event_local,
                        occurrence_local_start=occurrence_local,
                        interval_start=reservation.start_local,
                        interval_end=reservation.end_local,
                        zone=reservation.timezone,
                    )
                except ScheduleError:
                    complete = False
                    continue
                busy.append(
                    BusyInterval(
                        interval_start,
                        interval_end,
                        reservation.resource_id,
                        (
                            ConflictSeverity.WARNING
                            if effective.status == "tentative"
                            or effective.busy_mode == "tentative"
                            else ConflictSeverity.BLOCKING
                        ),
                        reveal_details=False,
                        source_id=root.id,
                        source_revision=root.version,
                        reason="resource_reserved",
                        subject_kind="resource",
                    )
                )
            for leg in effective_legs:
                try:
                    interval_start, interval_end = shifted_local_interval(
                        event_local_start=event_local,
                        occurrence_local_start=occurrence_local,
                        interval_start=leg.start_local,
                        interval_end=leg.end_local,
                        zone=leg.timezone,
                        offset_choice=leg.offset_choice,
                    )
                except ScheduleError:
                    complete = False
                    continue
                severity = (
                    ConflictSeverity.WARNING
                    if effective.status == "tentative"
                    or effective.busy_mode == "tentative"
                    else ConflictSeverity.BLOCKING
                )
                if leg.driver_member_id in wanted_members:
                    busy.append(
                        BusyInterval(
                            interval_start,
                            interval_end,
                            leg.driver_member_id,
                            severity,
                            reveal_details=False,
                            source_id=root.id,
                            source_revision=root.version,
                            reason="travel",
                        )
                    )
                for resource_id in parsed_leg_resources.get(leg.id, ()):
                    if resource_id in wanted_resources:
                        busy.append(
                            BusyInterval(
                                interval_start,
                                interval_end,
                                resource_id,
                                severity,
                                reveal_details=False,
                                source_id=root.id,
                                source_revision=root.version,
                                reason="travel",
                                subject_kind="resource",
                            )
                        )
    return EffectiveBusyProjection(busy, complete, occurrence_count, revisions)


__all__ = ["EffectiveBusyProjection", "load_effective_busy_projection"]
