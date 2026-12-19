from __future__ import annotations

import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
    CalendarEventTransportLeg,
    CalendarMember,
)
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.access import fail
from app.services.calendar.members import actor_member


CREATOR_ONLY_FIELDS = frozenset(
    {
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
    }
)


def _child_creator(session: Session, event: CalendarEvent) -> CalendarMember | None:
    if event.created_by_member_id != event.organizer_member_id:
        return None
    creator = session.get(CalendarMember, event.created_by_member_id)
    if (
        creator is None
        or creator.household_id != event.household_id
        or creator.kind != "child"
    ):
        return None
    return creator


def require_creator_patch(
    session: Session,
    *,
    actor: User,
    event: CalendarEvent,
    changes: EventChanges,
) -> None:
    """Reject non-creator personal changes before a version can be claimed."""
    mine = actor_member(session, actor)
    if mine.id == event.created_by_member_id:
        return
    if CREATOR_ONLY_FIELDS.intersection(changes.model_fields_set):
        fail("forbidden", "Only the event creator may change personal fields.", 403)
    if (
        _child_creator(session, event) is not None
        and "organizer_member_id" in changes.model_fields_set
        and changes.organizer_member_id != event.organizer_member_id
    ):
        fail("forbidden", "A supervised personal event cannot be reassigned.", 403)


def require_clone_protected_values(
    session: Session,
    *,
    actor: User,
    source: CalendarEvent,
    data: EventWrite,
) -> None:
    """Fail closed if an internal clone lost creator-owned source values."""
    mine = actor_member(session, actor)
    if mine.id == source.created_by_member_id:
        return
    protected_values_match = (
        data.private_notes == source.private_notes
        and data.directions_url == source.directions_url
        and data.meeting_url == source.meeting_url
        and [item.model_dump(mode="json", exclude_none=True) for item in data.reminder_rules]
        == json.loads(source.reminder_rules_json)
    )
    if not protected_values_match:
        fail("forbidden", "Only the event creator may change personal fields.", 403)
    if (
        _child_creator(session, source) is not None
        and data.organizer_member_id != source.organizer_member_id
    ):
        fail("forbidden", "A supervised personal event cannot be reassigned.", 403)


def is_supervised_child_personal_update(
    session: Session,
    *,
    actor: User,
    event: CalendarEvent | None,
    organizer: CalendarMember,
    people: list[CalendarMember],
) -> bool:
    if (
        event is None
        or actor.role not in {UserRole.PARENT, UserRole.PARENT_ADMIN}
        or event.household_id != actor.household_id
        or event.scope != "personal"
        or event.created_by_member_id != event.organizer_member_id
    ):
        return False
    child_owner = _child_creator(session, event)
    if (
        child_owner is None
        or child_owner.active_until is not None
    ):
        return False
    if organizer.id != child_owner.id:
        fail("forbidden", "A supervised personal event cannot be reassigned.", 403)
    retained_people = {child_owner.id}
    retained_people.update(
        session.scalars(
            select(CalendarEventGrant.member_id).where(
                CalendarEventGrant.event_id == event.id,
                CalendarEventGrant.household_id == event.household_id,
            )
        )
    )
    retained_people.update(
        session.scalars(
            select(CalendarEventParticipant.member_id).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
            )
        )
    )
    retained_people.update(
        session.scalars(
            select(CalendarEventTransportLeg.driver_member_id).where(
                CalendarEventTransportLeg.event_id == event.id,
                CalendarEventTransportLeg.household_id == event.household_id,
            )
        )
    )
    if any(person.id not in retained_people for person in people):
        fail("forbidden", "A supervised personal event cannot add people.", 403)
    return True


__all__ = [
    "is_supervised_child_personal_update",
    "require_clone_protected_values",
    "require_creator_patch",
]
