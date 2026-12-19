from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import json
from typing import Any, NoReturn

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventGuest,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarMember,
    CalendarMemberWindow,
)
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.services.calendar.allowed_actions import event_allowed_actions
from app.services.calendar.layers_access import module_grants
from app.services.calendar.members import (
    actor_member,
    calendar_module_access,
    format_person_id,
    list_active_roster,
    parse_person_id,
    resolve_person,
    sync_household_members,
)
from app.services.calendar.membership_dates import (
    load_household_membership_zone,
    membership_day,
)


def member_picker_payload(session: Session, *, actor: User) -> dict[str, Any]:
    household = session.get(Household, actor.household_id)
    if household is None:
        return {"members": [], "timezone": "UTC", "default_member_id": None}
    mine = actor_member(session, actor)
    members = list_active_roster(session, actor=actor)
    module_can_view, module_can_manage = calendar_module_access(session, actor)
    is_child = actor.role == UserRole.CHILD
    return {
        "members": [
            {
                "id": member.id,
                "kind": member.kind,
                "display_name": member.display_name,
                "accent": member.accent,
                "active_from": member.active_from.isoformat()
                if member.active_from
                else None,
                "active_until": member.active_until.isoformat()
                if member.active_until
                else None,
                "is_self": member.id == mine.id,
                "can_view": module_can_view
                and (member.id == mine.id or not is_child),
                "can_schedule": module_can_manage
                and (member.id == mine.id or not is_child),
            }
            for member in members
        ],
        "timezone": household.timezone,
        "default_member_id": mine.id,
    }


@dataclass
class CalendarError(Exception):
    code: str
    message: str
    status_code: int
    extra: dict[str, Any] | None = None


def fail(code: str, message: str, status_code: int, **extra: Any) -> NoReturn:
    raise CalendarError(code, message, status_code, extra or None)


@dataclass(frozen=True)
class EventAccess:
    can_view: bool
    can_manage: bool
    can_view_private: bool
    actor_member_id: str
    module_can_manage: bool


def _event_member_sets(
    session: Session, event: CalendarEvent
) -> tuple[set[str], set[str]]:
    viewers = set(
        session.scalars(
            select(CalendarEventGrant.member_id).where(
                CalendarEventGrant.event_id == event.id,
                CalendarEventGrant.household_id == event.household_id,
            )
        )
    )
    participants = set(
        session.scalars(
            select(CalendarEventParticipant.member_id).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
            )
        )
    )
    return viewers, participants


def event_access(
    session: Session,
    *,
    event: CalendarEvent,
    actor: User,
    occurrence_start: datetime | None = None,
    module_access: tuple[bool, bool] | None = None,
) -> EventAccess:
    if event.household_id != actor.household_id:
        fail("not_found", "Event not found.", 404)
    mine = actor_member(session, actor)
    module_can_view, module_can_manage = module_access or calendar_module_access(
        session, actor
    )
    viewers, participants = _event_member_sets(session, event)
    included = mine.id in viewers or mine.id in participants
    creator = mine.id == event.created_by_member_id
    organizer = mine.id == event.organizer_member_id
    owner = creator or organizer
    creator_member = session.get(CalendarMember, event.created_by_member_id)
    child_created = creator_member is not None and creator_member.kind == "child"
    child_included = session.scalar(
        select(CalendarMember.id)
        .where(
            CalendarMember.household_id == event.household_id,
            CalendarMember.kind == "child",
            CalendarMember.active_until.is_(None),
            CalendarMember.id.in_(
                viewers
                | participants
                | {event.created_by_member_id, event.organizer_member_id}
            ),
        )
        .limit(1)
    ) is not None

    if event.scope == "family":
        effective_start = occurrence_start or event.start_utc
        household_zone = load_household_membership_zone(
            session, household_id=event.household_id
        )
        membership_date = (
            membership_day(effective_start, household_zone)
            if household_zone is not None
            else None
        )
        windows = list(
            session.scalars(
                select(CalendarMemberWindow).where(
                    CalendarMemberWindow.member_id == mine.id,
                    CalendarMemberWindow.household_id == event.household_id,
                )
            )
        )
        can_view = (
            any(
                membership_date is not None
                and membership_date >= window.active_from
                and (
                    window.active_until is None
                    or membership_date < window.active_until
                )
                for window in windows
            )
            if windows
            else (
                membership_date is not None
                and (mine.active_from is None or membership_date >= mine.active_from)
                and (
                    mine.active_until is None
                    or membership_date < mine.active_until
                )
            )
        )
    elif event.scope == "personal":
        can_view = owner
        # Parents supervise every child's personal plan, but never another
        # parent's private event.
        if actor.role != UserRole.CHILD and child_created:
            can_view = True
    else:
        can_view = included or owner or (actor.role != UserRole.CHILD and child_included)

    can_view = bool(module_can_view and can_view)
    if actor.role == UserRole.CHILD:
        can_manage_object = event.scope == "personal" and creator
    elif event.scope == "personal":
        can_manage_object = owner or child_created
    elif event.scope == "family":
        can_manage_object = True
    else:
        can_manage_object = owner or child_included
    can_manage = bool(can_view and module_can_manage and can_manage_object)
    return EventAccess(
        can_view=can_view,
        can_manage=can_manage,
        can_view_private=bool(can_view and creator),
        actor_member_id=mine.id,
        module_can_manage=bool(module_can_manage),
    )


def can_view_event(
    session: Session,
    *,
    event: CalendarEvent,
    actor: User,
    occurrence_start: datetime | None = None,
    module_access: tuple[bool, bool] | None = None,
) -> bool:
    return event_access(
        session,
        event=event,
        actor=actor,
        occurrence_start=occurrence_start,
        module_access=module_access,
    ).can_view


def require_event_view(
    session: Session,
    *,
    event: CalendarEvent,
    actor: User,
    occurrence_start: datetime | None = None,
    module_access: tuple[bool, bool] | None = None,
) -> EventAccess:
    access = event_access(
        session,
        event=event,
        actor=actor,
        occurrence_start=occurrence_start,
        module_access=module_access,
    )
    if not access.can_view:
        fail("not_found", "Event not found.", 404)
    return access


def require_event_manage(session: Session, *, event: CalendarEvent, actor: User) -> EventAccess:
    access = require_event_view(session, event=event, actor=actor)
    if not access.can_manage:
        fail("forbidden", "You cannot change this event.", 403)
    return access


def _loads(value: str | None, fallback: Any) -> Any:
    if value is None:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        fail("service_unavailable", "Stored calendar data is invalid.", 503)


def pack_event(
    session: Session,
    *,
    event: CalendarEvent,
    actor: User,
    include_private: bool = True,
    original_occurrence_key: str | None = None,
    response_event_id: str | None = None,
    module_access: tuple[bool, bool] | None = None,
    link_bundle: dict[str, Any] | None = None,
) -> dict[str, Any]:
    access = require_event_view(
        session, event=event, actor=actor, module_access=module_access
    )
    grants = list(
        session.scalars(
            select(CalendarEventGrant).where(
                CalendarEventGrant.event_id == event.id,
                CalendarEventGrant.household_id == event.household_id,
            )
        )
    )
    participants = list(
        session.scalars(
            select(CalendarEventParticipant).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
            )
        )
    )
    guests = list(
        session.scalars(
            select(CalendarEventGuest).where(
                CalendarEventGuest.event_id == event.id,
                CalendarEventGuest.household_id == event.household_id,
            )
        )
    )
    legs = list(
        session.scalars(
            select(CalendarEventTransportLeg).where(
                CalendarEventTransportLeg.event_id == event.id,
                CalendarEventTransportLeg.household_id == event.household_id,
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
    participant_ids = {row.member_id for row in participants}
    school_module_can_manage = False
    school_eligible_member_ids: set[str] = set()
    if (
        actor.role in {UserRole.PARENT, UserRole.PARENT_ADMIN}
        and access.can_manage
        and event.deleted_at is None
        and event.status in {"confirmed", "tentative"}
    ):
        school_module_can_manage = module_grants(
            session, actor, {"homeschool"}
        ).get("homeschool", (False, False))[1]
        if school_module_can_manage and participant_ids:
            school_eligible_member_ids = set(
                session.scalars(
                    select(CalendarMember.id)
                    .join(Child, Child.id == CalendarMember.child_id)
                    .where(
                        CalendarMember.household_id == event.household_id,
                        CalendarMember.id.in_(participant_ids),
                        CalendarMember.kind == "child",
                        CalendarMember.active_until.is_(None),
                        Child.household_id == event.household_id,
                        Child.active.is_(True),
                    )
                )
            )
    # Source modules must reauthorize links at read time. Never serialize the
    # normalized storage rows directly: recipe/chore/family source IDs can be
    # more private than the Calendar event itself.
    if link_bundle is None:
        from app.services.calendar.layers import pack_links

        link_bundle = pack_links(
            session,
            household_id=event.household_id,
            identity=actor,
            event_ids=[event.id],
        ).get(event.id, {"source_links": []})
    packed_participants: list[dict[str, Any]] = []
    for participant in participants:
        occurrence_response = (
            session.get(
                CalendarEventOccurrenceResponse,
                {
                    "event_id": response_event_id or event.id,
                    "member_id": participant.member_id,
                    "household_id": event.household_id,
                    "original_occurrence_key": original_occurrence_key,
                },
            )
            if original_occurrence_key is not None
            else None
        )
        effective_response = occurrence_response or participant
        item: dict[str, Any] = {
            "member_id": participant.member_id,
            "role": participant.role,
            "response": effective_response.response,
        }
        if effective_response.response_comment is not None and (
            access.can_view_private or participant.member_id == access.actor_member_id
        ):
            item["response_comment"] = effective_response.response_comment
        packed_participants.append(item)
    payload: dict[str, Any] = {
        "id": event.id,
        "version": event.version,
        "created_by_member_id": event.created_by_member_id,
        "organizer_member_id": event.organizer_member_id,
        "scope": event.scope,
        "title": event.title,
        "status": event.status,
        "busy_mode": event.busy_mode,
        "time": {
            "all_day": event.all_day,
            "start": event.start_local,
            "end": event.end_local,
            "timezone": event.timezone,
            **(
                {"start_offset_choice": event.start_offset_choice}
                if event.start_offset_choice is not None and not event.all_day
                else {}
            ),
            **(
                {"end_offset_choice": event.end_offset_choice}
                if event.end_offset_choice is not None and not event.all_day
                else {}
            ),
        },
        "recurrence": _loads(event.recurrence_json, None),
        "viewers": [{"member_id": row.member_id} for row in grants],
        "participants": packed_participants,
        "guests": [
            {
                "id": row.id,
                "display_name": row.display_name,
                "role": row.role,
                "response": row.response,
            }
            for row in guests
        ],
        "transport_legs": [
            {
                "id": row.id,
                "driver_member_id": row.driver_member_id,
                "kind": row.kind,
                "start": row.start_local,
                "end": row.end_local,
                "timezone": row.timezone,
                "resource_ids": _loads(row.resource_ids_json, []),
                **({"offset_choice": row.offset_choice} if row.offset_choice else {}),
            }
            for row in legs
        ],
        "resource_reservations": [
            {
                "resource_id": row.resource_id,
                "start": row.start_local,
                "end": row.end_local,
                "timezone": row.timezone,
            }
            for row in resources
        ],
        "screen_publication": {
            "mode": event.screen_mode,
            **({"safe_label": event.screen_safe_label} if event.screen_safe_label else {}),
        },
        "source_links": link_bundle.get("source_links", []),
        "deleted_at": event.deleted_at.isoformat().replace("+00:00", "Z")
        if event.deleted_at
        else None,
        "recoverable_until": event.recoverable_until.isoformat().replace("+00:00", "Z")
        if event.recoverable_until
        else None,
        "allowed_actions": event_allowed_actions(
            role=actor.role,
            scope=event.scope,
            status=event.status,
            deleted=event.deleted_at is not None,
            can_view=access.can_view,
            can_manage=access.can_manage,
            module_can_manage=access.module_can_manage,
            actor_member_id=access.actor_member_id,
            creator_member_id=event.created_by_member_id,
            participant_member_ids=participant_ids,
            school_module_can_manage=school_module_can_manage,
            school_eligible_member_ids=school_eligible_member_ids,
        ),
        "tags": _loads(event.tags_json, []),
    }
    for key, value in (
        ("description", event.description),
        ("place", event.place),
        ("color", event.color),
    ):
        if value is not None:
            payload[key] = value
    if include_private and access.can_view_private:
        if event.private_notes is not None:
            payload["private_notes"] = event.private_notes
        if event.directions_url is not None:
            payload["directions_url"] = event.directions_url
        if event.meeting_url is not None:
            payload["meeting_url"] = event.meeting_url
        payload["reminder_rules"] = _loads(event.reminder_rules_json, [])
    if "school_link" in link_bundle:
        payload["school_link"] = link_bundle["school_link"]
    return payload
