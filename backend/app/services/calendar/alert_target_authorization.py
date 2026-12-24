"""Current Calendar target and recipient authorization primitives."""

from __future__ import annotations

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderMute
from app.models.calendar_conflict_scan import CalendarConflictWitness
from app.models.calendar_requests import CalendarRequest
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.models.notifications import Notification
from app.services.calendar.access import CalendarError, can_view_event
from app.services.calendar.alert_recipients import (
    event_reminder_member_ids,
    is_event_reminder_recipient,
)
from app.services.calendar.conflict_discovery import ConflictPair, current_witness_pair
from app.services.modules import ModuleService

MODULE_CALENDAR = "calendar"


def active_calendar_user(
    session: Session,
    user: User | None,
    household_id: int,
    *,
    read_only: bool = False,
) -> bool:
    if user is None or not user.active or user.household_id != household_id:
        return False
    if user.role == UserRole.CHILD:
        child = session.get(Child, user.child_id)
        if child is None or not child.active or child.household_id != household_id:
            return False
    service = ModuleService()
    if read_only:
        return service.can_access_module_read_only(
            session, user, MODULE_CALENDAR
        )
    return service.can_access_module(session, user, MODULE_CALENDAR)


def authorized_event_occurrence(
    session: Session,
    *,
    user: User,
    event_id: str,
    original_occurrence_key: str | None = None,
) -> CalendarEvent | None:
    """Resolve the currently effective authorized event for a stable occurrence."""
    try:
        event = session.get(CalendarEvent, event_id)
        if (
            event is None
            or event.household_id != user.household_id
            or event.status not in {"confirmed", "tentative"}
            or getattr(event, "deleted_at", None) is not None
        ):
            return None
        occurrence_start = None
        if original_occurrence_key is not None:
            from app.services.calendar.read_busy import find_event_occurrence

            occurrence_start = find_event_occurrence(
                session,
                event=event,
                original_occurrence_key=original_occurrence_key,
            ).start_utc
        if original_occurrence_key is None:
            effective = event
        else:
            exception = session.scalar(
                select(CalendarRecurrenceException).where(
                    CalendarRecurrenceException.event_id == event.id,
                    CalendarRecurrenceException.household_id == event.household_id,
                    CalendarRecurrenceException.original_occurrence_key
                    == original_occurrence_key,
                )
            )
            if exception is None:
                effective = event
            elif exception.action == "cancel" or exception.override_event_id is None:
                return None
            else:
                effective = session.get(CalendarEvent, exception.override_event_id)
        if (
            effective is None
            or effective.household_id != user.household_id
            or effective.status not in {"confirmed", "tentative"}
            or getattr(effective, "deleted_at", None) is not None
            or not can_view_event(
                session,
                event=effective,
                actor=user,
                occurrence_start=occurrence_start,
            )
        ):
            return None
        return effective
    except (CalendarError, LookupError, TypeError, ValueError):
        return None


def _user_member_ids(session: Session, user: User) -> set[str]:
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
        )
    )


def conflict_pair_recipient_authorized(
    session: Session,
    *,
    pair: ConflictPair,
    user: User,
) -> bool:
    """Require the affected person and both actual occurrences to authorize."""
    member_ids = _user_member_ids(session, user)
    if pair.subject_id not in member_ids:
        return False
    for occurrence in (pair.left, pair.right):
        root = session.get(CalendarEvent, occurrence.event_id)
        effective = authorized_event_occurrence(
            session,
            user=user,
            event_id=occurrence.event_id,
            original_occurrence_key=occurrence.occurrence_key,
        )
        if (
            root is None
            or effective is None
            or root.household_id != user.household_id
            or not member_ids.intersection(
                event_reminder_member_ids(
                    session,
                    root_event=root,
                    effective_event=effective,
                    original_occurrence_key=occurrence.occurrence_key,
                )
            )
            or session.scalar(
                select(CalendarReminderMute.id).where(
                    CalendarReminderMute.household_id == user.household_id,
                    CalendarReminderMute.user_id == user.id,
                    CalendarReminderMute.event_id.in_({root.id, effective.id}),
                )
            )
        ):
            return False
    return pair.overlap_start < pair.overlap_end


def _link_matches_conflict_pair(
    session: Session,
    *,
    link: CalendarNotificationLink,
    pair: ConflictPair,
) -> bool:
    if link.target_kind != "calendar_event" or link.event_id is None:
        return False
    for occurrence in (pair.left, pair.right):
        if occurrence.event_id != link.event_id:
            continue
        event = session.get(CalendarEvent, occurrence.event_id)
        expected_key = (
            occurrence.occurrence_key
            if event is not None and event.recurrence_json is not None
            else None
        )
        return bool(
            event is not None
            and event.household_id == link.household_id
            and link.original_occurrence_key == expected_key
        )
    return False


def conflict_notification_authorized(
    session: Session,
    *,
    notification: Notification,
    user: User,
    link: CalendarNotificationLink,
    read_only: bool = False,
) -> bool:
    if (
        notification.module_key != MODULE_CALENDAR
        or notification.category != "calendar_conflict"
        or notification.user_id != user.id
        or notification.household_id != user.household_id
        or not active_calendar_user(
            session,
            user,
            notification.household_id,
            read_only=read_only,
        )
    ):
        return False
    witnesses = list(
        session.scalars(
            select(CalendarConflictWitness)
            .where(CalendarConflictWitness.notification_id == notification.id)
            .limit(2)
        )
    )
    if len(witnesses) != 1:
        return False
    witness = witnesses[0]
    if (
        witness.disposition != "notified"
        or witness.household_id != notification.household_id
        or witness.user_id != notification.user_id
    ):
        return False
    member_ids = _user_member_ids(session, user)
    pair = current_witness_pair(
        session,
        witness=witness,
        member_ids=tuple(member_ids),
    )
    return bool(
        pair is not None
        and conflict_pair_recipient_authorized(session, pair=pair, user=user)
        and _link_matches_conflict_pair(session, link=link, pair=pair)
    )


def request_allowed(session: Session, user: User, request_id: str) -> bool:
    request = session.get(CalendarRequest, request_id)
    return bool(
        request is not None
        and request.household_id == user.household_id
        and (
            user.role in {UserRole.PARENT, UserRole.PARENT_ADMIN}
            or request.requester_user_id == user.id
        )
    )


__all__ = [
    "active_calendar_user",
    "authorized_event_occurrence",
    "conflict_notification_authorized",
    "conflict_pair_recipient_authorized",
    "request_allowed",
]
