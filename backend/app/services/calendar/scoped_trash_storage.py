from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventGuest,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventSourceLink,
    CalendarEventTransportLeg,
)
from app.services.calendar.recurrence_lifecycle import original_occurrence_date
from app.services.calendar.read import find_event_occurrence
from app.services.calendar.schedule import resolve_local_time


RECOVERY_DAYS = 30


def as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _shift_local(value: str, days: int) -> str:
    return (datetime.fromisoformat(value) + timedelta(days=days)).isoformat(
        timespec="minutes"
    )


def copy_event_relations(
    session: Session,
    *,
    source: CalendarEvent,
    target: CalendarEvent,
    day_shift: int,
    occurrence_key: str | None = None,
) -> None:
    occurrence_responses = {
        row.member_id: row
        for row in session.scalars(
            select(CalendarEventOccurrenceResponse).where(
                CalendarEventOccurrenceResponse.event_id == source.id,
                CalendarEventOccurrenceResponse.household_id == source.household_id,
                CalendarEventOccurrenceResponse.original_occurrence_key
                == (occurrence_key or ""),
            )
        )
    }
    for row in session.scalars(
        select(CalendarEventGrant).where(
            CalendarEventGrant.event_id == source.id,
            CalendarEventGrant.household_id == source.household_id,
        )
    ):
        session.add(
            CalendarEventGrant(
                event_id=target.id,
                member_id=row.member_id,
                household_id=target.household_id,
                permission=row.permission,
            )
        )
    for row in session.scalars(
        select(CalendarEventParticipant).where(
            CalendarEventParticipant.event_id == source.id,
            CalendarEventParticipant.household_id == source.household_id,
        )
    ):
        response = occurrence_responses.get(row.member_id)
        session.add(
            CalendarEventParticipant(
                event_id=target.id,
                member_id=row.member_id,
                household_id=target.household_id,
                role=row.role,
                response=response.response if response else row.response,
                response_comment=response.response_comment if response else row.response_comment,
                proposed_time_json=response.proposed_time_json if response else row.proposed_time_json,
                responded_at=response.responded_at if response else row.responded_at,
            )
        )
    for row in session.scalars(
        select(CalendarEventGuest).where(
            CalendarEventGuest.event_id == source.id,
            CalendarEventGuest.household_id == source.household_id,
        )
    ):
        session.add(
            CalendarEventGuest(
                event_id=target.id,
                household_id=target.household_id,
                display_name=row.display_name,
                role=row.role,
                response=row.response,
            )
        )
    for row in session.scalars(
        select(CalendarEventResource).where(
            CalendarEventResource.event_id == source.id,
            CalendarEventResource.household_id == source.household_id,
        )
    ):
        session.add(
            CalendarEventResource(
                event_id=target.id,
                resource_id=row.resource_id,
                household_id=target.household_id,
                start_local=_shift_local(row.start_local, day_shift),
                end_local=_shift_local(row.end_local, day_shift),
                timezone=row.timezone,
            )
        )
    for row in session.scalars(
        select(CalendarEventTransportLeg).where(
            CalendarEventTransportLeg.event_id == source.id,
            CalendarEventTransportLeg.household_id == source.household_id,
        )
    ):
        session.add(
            CalendarEventTransportLeg(
                event_id=target.id,
                household_id=target.household_id,
                driver_member_id=row.driver_member_id,
                kind=row.kind,
                start_local=_shift_local(row.start_local, day_shift),
                end_local=_shift_local(row.end_local, day_shift),
                timezone=row.timezone,
                offset_choice=row.offset_choice,
                resource_ids_json=row.resource_ids_json,
            )
        )
    for row in session.scalars(
        select(CalendarEventSourceLink).where(
            CalendarEventSourceLink.event_id == source.id,
            CalendarEventSourceLink.household_id == source.household_id,
        )
    ):
        session.add(
            CalendarEventSourceLink(
                event_id=target.id,
                household_id=target.household_id,
                kind=row.kind,
                source_id=row.source_id,
                safe_label=row.safe_label,
                source_revision=row.source_revision,
            )
        )


def detached_clone(
    session: Session,
    *,
    source: CalendarEvent,
    parent: CalendarEvent,
    occurrence_key: str,
    recurrence: dict | None,
    now: datetime,
) -> CalendarEvent:
    occurrence = find_event_occurrence(
        session, event=parent, original_occurrence_key=occurrence_key
    )
    original_start = (
        date.fromisoformat(source.start_local)
        if source.all_day
        else datetime.fromisoformat(source.start_local).date()
    )
    selected_start = original_occurrence_date(occurrence_key)
    day_shift = (selected_start - original_start).days
    if source.all_day:
        duration_days = max(
            1,
            (date.fromisoformat(source.end_local) - date.fromisoformat(source.start_local)).days,
        )
        start_local = selected_start.isoformat()
        end_local = (selected_start + timedelta(days=duration_days)).isoformat()
    else:
        start_value = datetime.fromisoformat(occurrence_key)
        local_duration = datetime.fromisoformat(source.end_local) - datetime.fromisoformat(
            source.start_local
        )
        start_local = start_value.isoformat(timespec="minutes")
        end_local = (start_value + local_duration).isoformat(timespec="minutes")
    start_utc, end_utc = occurrence.start_utc, occurrence.end_utc
    if recurrence is not None:
        planned = datetime.fromisoformat(occurrence_key)
        resolved = resolve_local_time(planned, source.timezone, fold=0, recurring=True)
        if resolved is not None:
            start_utc = resolved.astimezone(UTC)
            end_utc = start_utc + (source.end_utc - source.start_utc)
    clone = CalendarEvent(
        household_id=source.household_id,
        created_by_member_id=source.created_by_member_id,
        organizer_member_id=source.organizer_member_id,
        scope=source.scope,
        title=source.title,
        description=source.description,
        private_notes=source.private_notes,
        place=source.place,
        directions_url=source.directions_url,
        meeting_url=source.meeting_url,
        color=source.color,
        tags_json=source.tags_json,
        status=source.status,
        busy_mode=source.busy_mode,
        all_day=source.all_day,
        start_local=start_local,
        end_local=end_local,
        timezone=source.timezone,
        start_offset_choice=source.start_offset_choice,
        end_offset_choice=source.end_offset_choice,
        start_utc=start_utc,
        end_utc=end_utc,
        recurrence_json=json.dumps(recurrence, separators=(",", ":")) if recurrence else None,
        reminder_rules_json=source.reminder_rules_json,
        school_link_json=source.school_link_json,
        screen_mode=source.screen_mode,
        screen_safe_label=source.screen_safe_label,
        source_uid=source.source_uid,
        series_parent_id=parent.id,
        version=1,
        deleted_at=now,
        recoverable_until=now + timedelta(days=RECOVERY_DAYS),
        updated_at=now,
    )
    session.add(clone)
    session.flush()
    copy_event_relations(
        session,
        source=source,
        target=clone,
        day_shift=day_shift,
        occurrence_key=occurrence_key,
    )
    session.flush()
    return clone


def mark_deleted(event: CalendarEvent, now: datetime) -> None:
    event.deleted_at = now
    event.recoverable_until = now + timedelta(days=RECOVERY_DAYS)
    event.updated_at = now


__all__ = ["as_utc", "detached_clone", "mark_deleted"]
