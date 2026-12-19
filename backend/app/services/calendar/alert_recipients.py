"""Current Calendar reminder recipients, separate from event visibility."""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventTransportLeg,
    CalendarMember,
)
from app.models.calendar_alerts import CalendarReminderMute
from app.models.identity import User
from app.services.calendar.access import can_view_event
from app.services.calendar.recurrence_lifecycle import canonical_single_occurrence_key


def _member_ids_for_user(session: Session, user: User) -> set[str]:
    conditions = [CalendarMember.user_id == user.id]
    if user.child_id is not None:
        conditions.append(CalendarMember.child_id == user.child_id)
    return set(
        session.scalars(
            select(CalendarMember.id).where(
                CalendarMember.household_id == user.household_id,
                CalendarMember.active_until.is_(None),
                or_(*conditions),
            )
        ).all()
    )


def _declined_member_ids(
    session: Session,
    *,
    root_event: CalendarEvent,
    effective_event: CalendarEvent,
    original_occurrence_key: str | None,
) -> set[str]:
    declined = set(
        session.scalars(
            select(CalendarEventParticipant.member_id).where(
                CalendarEventParticipant.event_id == effective_event.id,
                CalendarEventParticipant.household_id == effective_event.household_id,
                CalendarEventParticipant.response == "declined",
            )
        ).all()
    )
    occurrence_keys: set[str] = set()
    if root_event.recurrence_json is None and effective_event.id == root_event.id:
        canonical_key = canonical_single_occurrence_key(
            root_event, original_occurrence_key or root_event.start_local
        )
        occurrence_keys.add(canonical_key)
        if root_event.all_day:
            occurrence_keys.add(canonical_key[:10])
    elif original_occurrence_key is not None:
        occurrence_keys.add(original_occurrence_key)
    if not occurrence_keys:
        return declined
    declined.update(
        session.scalars(
            select(CalendarEventOccurrenceResponse.member_id).where(
                CalendarEventOccurrenceResponse.household_id
                == root_event.household_id,
                CalendarEventOccurrenceResponse.event_id.in_(
                    {root_event.id, effective_event.id}
                ),
                CalendarEventOccurrenceResponse.original_occurrence_key.in_(
                    occurrence_keys
                ),
                CalendarEventOccurrenceResponse.response == "declined",
            )
        ).all()
    )
    return declined


def event_reminder_member_ids(
    session: Session,
    *,
    root_event: CalendarEvent,
    effective_event: CalendarEvent | None = None,
    original_occurrence_key: str | None = None,
) -> set[str]:
    """Return explicit recipients without treating visibility as consent."""
    event = effective_event or root_event
    participant_ids = set(
        session.scalars(
            select(CalendarEventParticipant.member_id).where(
                CalendarEventParticipant.event_id == event.id,
                CalendarEventParticipant.household_id == event.household_id,
                CalendarEventParticipant.response != "declined",
            )
        ).all()
    )
    member_ids = set(participant_ids)
    member_ids.update(
        session.scalars(
            select(CalendarEventTransportLeg.driver_member_id).where(
                CalendarEventTransportLeg.event_id == event.id,
                CalendarEventTransportLeg.household_id == event.household_id,
            )
        ).all()
    )
    has_child_participant = session.scalar(
        select(CalendarMember.id)
        .where(
            CalendarMember.household_id == event.household_id,
            CalendarMember.id.in_(participant_ids or {""}),
            CalendarMember.kind == "child",
        )
        .limit(1)
    ) is not None
    if event.scope == "personal" or not has_child_participant:
        member_ids.add(event.created_by_member_id)
    member_ids.difference_update(
        _declined_member_ids(
            session,
            root_event=root_event,
            effective_event=event,
            original_occurrence_key=original_occurrence_key,
        )
    )
    return member_ids


def is_event_reminder_recipient(
    session: Session,
    *,
    root_event: CalendarEvent,
    user: User,
    effective_event: CalendarEvent | None = None,
    original_occurrence_key: str | None = None,
) -> bool:
    event = effective_event or root_event
    if user.household_id != root_event.household_id:
        return False
    member_ids = _member_ids_for_user(session, user)
    if not member_ids.intersection(
        event_reminder_member_ids(
            session,
            root_event=root_event,
            effective_event=event,
            original_occurrence_key=original_occurrence_key,
        )
    ):
        return False
    if session.scalar(
        select(CalendarReminderMute.id).where(
            CalendarReminderMute.household_id == root_event.household_id,
            CalendarReminderMute.user_id == user.id,
            CalendarReminderMute.event_id.in_({root_event.id, event.id}),
        )
    ):
        return False
    try:
        return can_view_event(session, event=event, actor=user)
    except (LookupError, TypeError, ValueError):
        return False


def event_reminder_users(
    session: Session,
    *,
    root_event: CalendarEvent,
    effective_event: CalendarEvent | None = None,
    original_occurrence_key: str | None = None,
) -> list[User]:
    event = effective_event or root_event
    member_ids = event_reminder_member_ids(
        session,
        root_event=root_event,
        effective_event=event,
        original_occurrence_key=original_occurrence_key,
    )
    if not member_ids:
        return []
    members = session.scalars(
        select(CalendarMember).where(
            CalendarMember.household_id == root_event.household_id,
            CalendarMember.id.in_(member_ids),
            CalendarMember.active_until.is_(None),
        )
    ).all()
    user_ids = {row.user_id for row in members if row.user_id is not None}
    child_ids = {row.child_id for row in members if row.child_id is not None}
    if not user_ids and not child_ids:
        return []
    candidates: Sequence[User] = session.scalars(
        select(User).where(
            User.household_id == root_event.household_id,
            User.active.is_(True),
            or_(
                User.id.in_(user_ids or {-1}),
                User.child_id.in_(child_ids or {-1}),
            ),
        )
    ).all()
    return [
        user
        for user in candidates
        if is_event_reminder_recipient(
            session,
            root_event=root_event,
            effective_event=event,
            original_occurrence_key=original_occurrence_key,
            user=user,
        )
    ]


__all__ = [
    "event_reminder_member_ids",
    "event_reminder_users",
    "is_event_reminder_recipient",
]
