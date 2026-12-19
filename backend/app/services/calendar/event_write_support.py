from __future__ import annotations

from datetime import UTC, datetime
import json
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent, CalendarEventGrant, CalendarEventGuest,
    CalendarEventParticipant, CalendarEventResource, CalendarEventSourceLink,
    CalendarEventTransportLeg, CalendarMember, CalendarResource,
)
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.calendar import EventWrite
from app.services.calendar.access import actor_member, calendar_module_access, fail, resolve_person
from app.services.calendar.availability import recheck_for_write
from app.services.calendar.availability_core import AvailabilityRecheck
from app.services.calendar.write_candidates import build_write_candidates
from app.services.calendar.layers import validate_links
from app.services.calendar.schedule import ScheduleError, resolve_local_time
from app.services.calendar.supervised_personal import (
    is_supervised_child_personal_update,
)

def _event_times(data: EventWrite) -> tuple[str, str, datetime, datetime, str | None, str | None]:
    zone = ZoneInfo(data.time.timezone)
    if data.time.all_day:
        start_local = data.time.start.isoformat()
        end_local = data.time.end.isoformat()
        start = datetime.combine(data.time.start, datetime.min.time(), zone).astimezone(UTC)
        end = datetime.combine(data.time.end, datetime.min.time(), zone).astimezone(UTC)
        return start_local, end_local, start, end, None, None
    start_naive = datetime.fromisoformat(data.time.start)
    end_naive = datetime.fromisoformat(data.time.end)
    folds = {"earlier": 0, "later": 1}
    start = resolve_local_time(
        start_naive,
        data.time.timezone,
        fold=folds.get(data.time.start_offset_choice),
        recurring=data.recurrence is not None,
    )
    end = resolve_local_time(
        end_naive,
        data.time.timezone,
        fold=folds.get(data.time.end_offset_choice),
        recurring=data.recurrence is not None,
    )
    if start is None or end is None:
        fail("invalid_local_time", "A recurring occurrence falls in a nonexistent local time.", 422)
    return (
        data.time.start,
        data.time.end,
        start.astimezone(UTC),
        end.astimezone(UTC),
        data.time.start_offset_choice,
        data.time.end_offset_choice,
    )


def safe_event_times(data: EventWrite):
    try:
        return _event_times(data)
    except ScheduleError as exc:
        code = (
            "ambiguous_local_time"
            if exc.__class__.__name__ == "AmbiguousLocalTimeError"
            else "invalid_local_time"
        )
        fail(code, str(exc), 422)


def validated_links(session: Session, **kwargs: Any) -> list[Any]:
    try:
        return validate_links(session, **kwargs)
    except HTTPException as exc:
        code = {
            401: "not_authenticated",
            403: "forbidden",
            404: "not_found",
        }.get(exc.status_code, "validation_error")
        message = exc.detail if isinstance(exc.detail, str) else "Calendar link validation failed."
        fail(code, message, exc.status_code)


def validate_conflict_token(
    session: Session,
    *,
    actor: User,
    event: CalendarEvent,
    participants: list[CalendarEventParticipant],
    resources: list[CalendarEventResource],
    token: str | None,
    creating: bool = False,
    issue_conflict_token_on_missing: bool = False,
) -> AvailabilityRecheck | None:
    transport_legs = list(
        session.scalars(
            select(CalendarEventTransportLeg).where(
                CalendarEventTransportLeg.event_id == event.id,
                CalendarEventTransportLeg.household_id == event.household_id,
            )
        )
    )
    candidates = build_write_candidates(
        event,
        participants,
        resources,
        transport_legs,
        exclude_event_id=None if creating else event.series_parent_id or event.id,
    )
    if not candidates:
        return None
    try:
        from app.services.calendar.read import fetch_internal_occurrences

        overlap_authorized = (
            actor.role in {UserRole.PARENT, UserRole.PARENT_ADMIN}
            or (actor.role == UserRole.CHILD and event.scope == "personal")
        )
        checked = recheck_for_write(
            session,
            actor,
            candidates,
            expected_conflict_token=token,
            allow_overlap=overlap_authorized,
            occurrence_fetcher=fetch_internal_occurrences,
            fetch_exclude_event_id=event.id if creating else None,
            allow_missing_preview=token is None,
        )
        if token is None:
            has_unknown = any(
                item.severity.value == "unknown"
                for item in checked.result.conflicts
            )
            has_blocking = any(
                item.severity.value == "blocking"
                for item in checked.result.conflicts
            )
            if issue_conflict_token_on_missing and (
                not checked.result.complete or has_unknown
            ):
                fail(
                    "conflict_changed",
                    "Availability changed; review conflicts again.",
                    409,
                )
            if has_blocking or has_unknown:
                if (
                    issue_conflict_token_on_missing
                    and overlap_authorized
                    and checked.token
                ):
                    fail(
                        "conflict_ack_required",
                        "Review scheduling conflicts before restoring.",
                        409,
                        conflict_token=checked.token,
                    )
                fail(
                    "conflict_ack_required",
                    "Review scheduling conflicts before saving.",
                    409,
                )
        return checked
    except ScheduleError as exc:
        fail("conflict_changed", str(exc), 409)


def validated_conflict_member_ids(
    session: Session,
    *,
    actor: User,
    event: CalendarEvent,
    token: str | None,
    creating: bool = False,
) -> tuple[str, ...]:
    """Return only member collisions proven by the current server recheck."""
    if token is None:
        return ()
    participants = list(
        session.scalars(
            select(CalendarEventParticipant).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
            )
        )
    )
    resources = list(
        session.scalars(
            select(CalendarEventResource).where(
                CalendarEventResource.event_id == event.id,
                CalendarEventResource.household_id == event.household_id,
            )
        )
    )
    checked = validate_conflict_token(
        session,
        actor=actor,
        event=event,
        participants=participants,
        resources=resources,
        token=token,
        creating=creating,
    )
    if checked is None:
        return ()
    return tuple(
        sorted(
            {
                item.subject_id
                for item in checked.result.conflicts
                if item.subject_id is not None
                and item.subject_kind == "member"
                and item.severity.value == "blocking"
            }
        )
    )


def validate_audience(
    session: Session,
    *,
    actor: User,
    data: EventWrite,
    existing_event: CalendarEvent | None = None,
) -> tuple[CalendarMember, list[CalendarMember]]:
    if not calendar_module_access(session, actor)[1]:
        fail("forbidden", "Calendar management access is required.", 403)
    mine = actor_member(session, actor)
    organizer = resolve_person(
        session, actor, person_id=data.organizer_member_id or mine.id
    )
    ids = set(data.viewer_member_ids)
    ids.update(item.member_id for item in data.participants)
    ids.update(item.driver_member_id for item in data.transport_legs)
    people = [resolve_person(session, actor, person_id=value) for value in sorted(ids)]
    if actor.role == UserRole.CHILD:
        if data.scope != "personal" or organizer.id != mine.id:
            fail("forbidden", "Children may save only their own personal events.", 403)
        if any(person.id != mine.id for person in people):
            fail("forbidden", "Children cannot assign other household members.", 403)
        if data.school_link or data.source_links or data.screen_publication.mode != "hidden":
            fail("forbidden", "This event requires parent review.", 403)
    elif data.scope == "personal":
        supervised = is_supervised_child_personal_update(
            session,
            actor=actor,
            event=existing_event,
            organizer=organizer,
            people=people,
        )
        if not supervised and organizer.id != mine.id:
            fail("forbidden", "A parent's personal event must belong to that parent.", 403)
    return organizer, people


def replace_related(
    session: Session,
    *,
    event: CalendarEvent,
    data: EventWrite,
    validated_links: list[Any],
    changed_fields: set[str] | None = None,
) -> tuple[list[CalendarEventParticipant], list[CalendarEventResource]]:
    replace_all = changed_fields is None
    changed_fields = changed_fields or set()
    replace_grants = replace_all or bool(
        {"scope", "viewer_member_ids", "participants"} & changed_fields
    )
    replace_participants = replace_all or "participants" in changed_fields
    replace_guests = replace_all or "guests" in changed_fields
    replace_resources = replace_all or "resource_reservations" in changed_fields
    replace_legs = replace_all or "transport_legs" in changed_fields
    replace_school = replace_all or bool(
        {"school_link", "participants"} & changed_fields
    )
    replace_sources = replace_all or "source_links" in changed_fields
    requested_resource_ids = {
        item.resource_id for item in data.resource_reservations
    }.union(
        resource_id
        for leg in data.transport_legs
        for resource_id in leg.resource_ids
    )
    available_resources = {
        row.id: row
        for row in session.scalars(
            select(CalendarResource).where(
                CalendarResource.household_id == event.household_id,
                CalendarResource.id.in_(tuple(requested_resource_ids) or ("",)),
                CalendarResource.active.is_(True),
            )
        )
    }
    if set(available_resources) != requested_resource_ids:
        fail("not_found", "Calendar resource not found.", 404)
    existing_participants = {
        row.member_id: row
        for row in session.scalars(
            select(CalendarEventParticipant).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
            )
        )
    }
    models_to_replace = []
    if replace_grants:
        models_to_replace.append(CalendarEventGrant)
    if replace_participants:
        models_to_replace.append(CalendarEventParticipant)
    if replace_guests:
        models_to_replace.append(CalendarEventGuest)
    if replace_resources:
        models_to_replace.append(CalendarEventResource)
    if replace_legs:
        models_to_replace.append(CalendarEventTransportLeg)
    if replace_sources:
        models_to_replace.append(CalendarEventSourceLink)
    for model in models_to_replace:
        session.execute(
            delete(model).where(
                model.event_id == event.id,
                model.household_id == event.household_id,
            )
        )
    if replace_grants:
        grant_ids = set(data.viewer_member_ids)
        if data.scope == "selected":
            grant_ids.update(item.member_id for item in data.participants)
        for member_id in sorted(grant_ids):
            session.add(
                CalendarEventGrant(
                    event_id=event.id,
                    member_id=member_id,
                    household_id=event.household_id,
                    permission="view",
                )
            )
    if replace_participants:
        participants = []
        for item in data.participants:
            previous = existing_participants.get(item.member_id)
            participants.append(
                CalendarEventParticipant(
                    event_id=event.id,
                    member_id=item.member_id,
                    household_id=event.household_id,
                    role=item.role,
                    response=previous.response if previous else "needs_action",
                    response_comment=previous.response_comment if previous else None,
                    proposed_time_json=previous.proposed_time_json if previous else None,
                    responded_at=previous.responded_at if previous else None,
                )
            )
        session.add_all(participants)
    else:
        participants = list(existing_participants.values())
    if replace_guests:
        session.add_all(
            CalendarEventGuest(
                event_id=event.id,
                household_id=event.household_id,
                display_name=item.display_name,
                role=item.role,
                response="needs_action",
            )
            for item in data.guests
        )
    if replace_resources:
        resources: list[CalendarEventResource] = []
        for item in data.resource_reservations:
            resource = available_resources[item.resource_id]
            row = CalendarEventResource(
                event_id=event.id,
                resource_id=resource.id,
                household_id=event.household_id,
                start_local=item.start,
                end_local=item.end,
                timezone=item.timezone,
            )
            resources.append(row)
            session.add(row)
    else:
        resources = list(
            session.scalars(
                select(CalendarEventResource).where(
                    CalendarEventResource.event_id == event.id,
                    CalendarEventResource.household_id == event.household_id,
                )
            )
        )
    if replace_legs:
        session.add_all(
            CalendarEventTransportLeg(
                event_id=event.id,
                household_id=event.household_id,
                driver_member_id=item.driver_member_id,
                kind=item.kind,
                start_local=item.start,
                end_local=item.end,
                timezone=item.timezone,
                offset_choice=item.offset_choice,
                resource_ids_json=json.dumps(item.resource_ids, separators=(",", ":")),
            )
            for item in data.transport_legs
        )
    if replace_school:
        school = next((item for item in validated_links if item.kind == "school"), None)
        event.school_link_json = (
            json.dumps(
                {
                    "student_member_ids": school.student_member_ids,
                    "subject_ids": school.subject_ids,
                    "attendance_backrefs": [],
                },
                separators=(",", ":"),
            )
            if school is not None
            else None
        )
    if replace_sources:
        for item in validated_links:
            if item.kind == "school":
                continue
            session.add(
                CalendarEventSourceLink(
                    event_id=event.id,
                    household_id=event.household_id,
                    kind=item.kind,
                    source_id=item.source_id or "",
                    safe_label=item.label,
                    source_revision=item.source_revision,
                )
            )
    session.flush()
    return participants, resources




def fetch_internal_busy_occurrences(session: Session, **kwargs: Any):
    from app.services.calendar.read import fetch_household_busy_occurrences

    return fetch_household_busy_occurrences(session, **kwargs)


__all__ = [
    "fetch_internal_busy_occurrences",
    "replace_related",
    "safe_event_times",
    "validate_audience",
    "validate_conflict_token",
    "validated_conflict_member_ids",
    "validated_links",
]
