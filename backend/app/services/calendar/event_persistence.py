from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any, Mapping

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent, CalendarEventGrant, CalendarEventGuest,
    CalendarEventParticipant, CalendarEventResource, CalendarEventSourceLink,
    CalendarEventTransportLeg,
)
from app.models.identity import User
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.access import actor_member, fail, require_event_manage
from app.services.calendar.alerts import record_event_change
from app.services.calendar.event_versions import claim_event_version
from app.services.calendar.event_write_support import (
    fetch_internal_busy_occurrences, replace_related, safe_event_times,
    validate_audience, validate_conflict_token, validated_links,
)
from app.services.calendar.schedule import ScheduleError, validate_event
from app.services.calendar.supervised_personal import (
    require_clone_protected_values,
    require_creator_patch,
)


def _create_event_no_commit(
    session: Session,
    *,
    actor: User,
    write: EventWrite,
    existing_event: CalendarEvent | None,
    created_by_member_id: str,
    conflict_acknowledgement_token: str | None,
    record_alerts: bool,
) -> CalendarEvent:
    organizer, _ = validate_audience(
        session,
        actor=actor,
        data=write,
        existing_event=existing_event,
    )
    start_local, end_local, start_utc, end_utc, start_choice, end_choice = safe_event_times(write)
    try:
        validate_event(
            session,
            household_id=actor.household_id,
            identity=actor,
            event_data=SimpleNamespace(starts_at=start_utc, ends_at=end_utc, timezone=write.time.timezone),
            existing_event=None,
            range_fetcher=fetch_internal_busy_occurrences,
        )
    except ScheduleError as exc:
        fail("validation_error", str(exc), 422)
    link_bundle = {
        "school_link": write.school_link.model_dump(mode="json") if write.school_link else None,
        "source_links": [item.model_dump(mode="json") for item in write.source_links],
    }
    validated = validated_links(
        session,
        household_id=actor.household_id,
        identity=actor,
        links=link_bundle,
        event=None,
        attendee_member_ids={item.member_id for item in write.participants},
    )
    event = CalendarEvent(
        household_id=actor.household_id,
        created_by_member_id=created_by_member_id,
        organizer_member_id=organizer.id,
        scope=write.scope,
        title=write.title,
        description=write.description,
        private_notes=write.private_notes,
        place=write.place,
        directions_url=write.directions_url,
        meeting_url=write.meeting_url,
        color=write.color,
        tags_json=json.dumps(write.tags, separators=(",", ":")),
        status="confirmed",
        busy_mode=write.busy_mode,
        all_day=write.time.all_day,
        start_local=start_local,
        end_local=end_local,
        timezone=write.time.timezone,
        start_offset_choice=start_choice,
        end_offset_choice=end_choice,
        start_utc=start_utc,
        end_utc=end_utc,
        recurrence_json=json.dumps(write.recurrence.model_dump(mode="json"), separators=(",", ":")) if write.recurrence else None,
        reminder_rules_json=json.dumps(
            [item.model_dump(mode="json", exclude_none=True) for item in write.reminder_rules],
            separators=(",", ":"),
        ),
        screen_mode=write.screen_publication.mode,
        screen_safe_label=write.screen_publication.safe_label,
        version=1,
    )
    session.add(event)
    session.flush()
    participants, resources = replace_related(
        session, event=event, data=write, validated_links=validated
    )
    validate_conflict_token(
        session,
        actor=actor,
        event=event,
        participants=participants,
        resources=resources,
        token=conflict_acknowledgement_token,
        creating=True,
    )
    if record_alerts:
        record_event_change(
            session,
            household_id=event.household_id,
            actor=actor,
            event=event,
            change={"kind": "created", "affected_dates": (event.start_utc.date().isoformat(),)},
        )
    return event


def create_event_no_commit(
    session: Session,
    *,
    household_id: int | None = None,
    identity: User | None = None,
    actor: User | None = None,
    data: EventWrite | Mapping[str, Any],
    idempotency_key: str | None = None,
    conflict_acknowledgement_token: str | None = None,
    record_alerts: bool = True,
) -> CalendarEvent:
    del idempotency_key
    actor = actor or identity
    if actor is None:
        fail("not_authenticated", "Not authenticated.", 401)
    if household_id is not None and household_id != actor.household_id:
        fail("not_found", "Event not found.", 404)
    write = data if isinstance(data, EventWrite) else EventWrite.model_validate(data)
    return _create_event_no_commit(
        session,
        actor=actor,
        write=write,
        existing_event=None,
        created_by_member_id=actor_member(session, actor).id,
        conflict_acknowledgement_token=conflict_acknowledgement_token,
        record_alerts=record_alerts,
    )


def authorize_event_clone(
    session: Session,
    *,
    source: CalendarEvent,
    actor: User,
    data: EventWrite | Mapping[str, Any],
) -> EventWrite:
    """Validate internal clone context without claiming or creating anything."""
    require_event_manage(session, event=source, actor=actor)
    write = data if isinstance(data, EventWrite) else EventWrite.model_validate(data)
    require_clone_protected_values(
        session,
        actor=actor,
        source=source,
        data=write,
    )
    validate_audience(
        session,
        actor=actor,
        data=write,
        existing_event=source,
    )
    return write


def create_event_clone_no_commit(
    session: Session,
    *,
    source: CalendarEvent,
    actor: User,
    data: EventWrite | Mapping[str, Any],
    conflict_acknowledgement_token: str | None = None,
) -> CalendarEvent:
    write = authorize_event_clone(
        session,
        source=source,
        actor=actor,
        data=data,
    )
    return _create_event_no_commit(
        session,
        actor=actor,
        write=write,
        existing_event=source,
        created_by_member_id=source.created_by_member_id,
        conflict_acknowledgement_token=conflict_acknowledgement_token,
        record_alerts=False,
    )


def stored_event_write(session: Session, event: CalendarEvent) -> EventWrite:
    grants = list(session.scalars(select(CalendarEventGrant).where(CalendarEventGrant.event_id == event.id)))
    participants = list(session.scalars(select(CalendarEventParticipant).where(CalendarEventParticipant.event_id == event.id)))
    guests = list(session.scalars(select(CalendarEventGuest).where(CalendarEventGuest.event_id == event.id)))
    resources = list(session.scalars(select(CalendarEventResource).where(CalendarEventResource.event_id == event.id)))
    legs = list(session.scalars(select(CalendarEventTransportLeg).where(CalendarEventTransportLeg.event_id == event.id)))
    links = list(session.scalars(select(CalendarEventSourceLink).where(CalendarEventSourceLink.event_id == event.id)))
    time: dict[str, Any] = {
        "all_day": event.all_day,
        "start": event.start_local,
        "end": event.end_local,
        "timezone": event.timezone,
    }
    if not event.all_day:
        if event.start_offset_choice:
            time["start_offset_choice"] = event.start_offset_choice
        if event.end_offset_choice:
            time["end_offset_choice"] = event.end_offset_choice
    school = json.loads(event.school_link_json) if event.school_link_json else None
    if school:
        school.pop("attendance_backrefs", None)
    return EventWrite.model_validate(
        {
            "title": event.title,
            "scope": event.scope,
            "time": time,
            "organizer_member_id": event.organizer_member_id,
            "viewer_member_ids": [row.member_id for row in grants if row.member_id not in {p.member_id for p in participants}],
            "participants": [{"member_id": row.member_id, "role": row.role} for row in participants],
            "guests": [{"display_name": row.display_name, "role": row.role} for row in guests],
            "description": event.description,
            "private_notes": event.private_notes,
            "place": event.place,
            "directions_url": event.directions_url,
            "meeting_url": event.meeting_url,
            "color": event.color,
            "tags": json.loads(event.tags_json),
            "busy_mode": event.busy_mode,
            "recurrence": json.loads(event.recurrence_json) if event.recurrence_json else None,
            "transport_legs": [
                {"driver_member_id": row.driver_member_id, "kind": row.kind, "start": row.start_local, "end": row.end_local, "timezone": row.timezone, "offset_choice": row.offset_choice, "resource_ids": json.loads(row.resource_ids_json)}
                for row in legs
            ],
            "resource_reservations": [
                {"resource_id": row.resource_id, "start": row.start_local, "end": row.end_local, "timezone": row.timezone}
                for row in resources
            ],
            "reminder_rules": json.loads(event.reminder_rules_json),
            "screen_publication": {"mode": event.screen_mode, **({"safe_label": event.screen_safe_label} if event.screen_safe_label else {})},
            "school_link": school,
            "source_links": [{"kind": row.kind, "source_id": row.source_id} for row in links],
        }
    )


def update_event_no_commit(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User | None = None,
    actor: User | None = None,
    data: EventChanges | Mapping[str, Any],
    expected_version: int,
    idempotency_key: str | None = None,
    conflict_acknowledgement_token: str | None = None,
    record_alerts: bool = True,
) -> CalendarEvent:
    del idempotency_key
    actor = actor or identity
    if actor is None:
        fail("not_authenticated", "Not authenticated.", 401)
    require_event_manage(session, event=event, actor=actor)
    changes = data if isinstance(data, EventChanges) else EventChanges.model_validate(data)
    require_creator_patch(session, actor=actor, event=event, changes=changes)
    current = stored_event_write(session, event).model_dump(mode="json")
    for field in changes.model_fields_set:
        current[field] = getattr(changes, field)
    write = EventWrite.model_validate(current)
    organizer, _ = validate_audience(
        session,
        actor=actor,
        data=write,
        existing_event=event,
    )
    changed_at = claim_event_version(
        session,
        event=event,
        expected_version=expected_version,
        action="saving",
    )
    previous_people = set(
        session.scalars(
            select(CalendarEventGrant.member_id).where(
                CalendarEventGrant.event_id == event.id,
                CalendarEventGrant.household_id == event.household_id,
            )
        )
    ).union(
        session.scalars(
            select(CalendarEventParticipant.member_id).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
            )
        )
    )
    start_local, end_local, start_utc, end_utc, start_choice, end_choice = safe_event_times(write)
    try:
        validate_event(
            session,
            household_id=event.household_id,
            identity=actor,
            event_data=SimpleNamespace(
                starts_at=start_utc,
                ends_at=end_utc,
                timezone=write.time.timezone,
            ),
            existing_event=event,
            range_fetcher=fetch_internal_busy_occurrences,
        )
    except ScheduleError as exc:
        fail("validation_error", str(exc), 422)
    link_fields_changed = bool(
        {"school_link", "source_links", "participants"} & changes.model_fields_set
    )
    validated = (
        validated_links(
            session,
            household_id=event.household_id,
            identity=actor,
            links={
                "school_link": write.school_link.model_dump(mode="json") if write.school_link else None,
                "source_links": [item.model_dump(mode="json") for item in write.source_links],
            },
            event=event,
            attendee_member_ids={item.member_id for item in write.participants},
        )
        if link_fields_changed
        else []
    )
    event.organizer_member_id = organizer.id
    event.scope = write.scope
    event.title = write.title
    event.description = write.description
    event.private_notes = write.private_notes
    event.place = write.place
    event.directions_url = write.directions_url
    event.meeting_url = write.meeting_url
    event.color = write.color
    event.tags_json = json.dumps(write.tags, separators=(",", ":"))
    event.busy_mode = write.busy_mode
    event.all_day = write.time.all_day
    event.start_local, event.end_local = start_local, end_local
    event.start_utc, event.end_utc = start_utc, end_utc
    event.timezone = write.time.timezone
    event.start_offset_choice, event.end_offset_choice = start_choice, end_choice
    event.recurrence_json = json.dumps(write.recurrence.model_dump(mode="json"), separators=(",", ":")) if write.recurrence else None
    event.reminder_rules_json = json.dumps(
        [item.model_dump(mode="json", exclude_none=True) for item in write.reminder_rules],
        separators=(",", ":"),
    )
    event.screen_mode = write.screen_publication.mode
    event.screen_safe_label = write.screen_publication.safe_label
    event.updated_at = changed_at
    participants, resources = replace_related(
        session,
        event=event,
        data=write,
        validated_links=validated,
        changed_fields=set(changes.model_fields_set),
    )
    validate_conflict_token(
        session,
        actor=actor,
        event=event,
        participants=participants,
        resources=resources,
        token=conflict_acknowledgement_token,
    )
    if record_alerts:
        current_people = {
            row.member_id for row in participants
        }.union(
            session.scalars(
                select(CalendarEventGrant.member_id).where(
                    CalendarEventGrant.event_id == event.id,
                    CalendarEventGrant.household_id == event.household_id,
                )
            )
        )
        record_event_change(
            session,
            household_id=event.household_id,
            actor=actor,
            event=event,
            change={
                "kind": "updated",
                "removed_person_ids": tuple(sorted(previous_people - current_people)),
                "affected_dates": (event.start_utc.date().isoformat(),),
            },
        )
    return event



__all__ = [
    "authorize_event_clone",
    "create_event_clone_no_commit",
    "create_event_no_commit",
    "stored_event_write",
    "update_event_no_commit",
]
