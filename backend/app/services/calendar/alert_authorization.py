"""Fresh authorization for Calendar inbox and provider delivery."""

from __future__ import annotations

from datetime import UTC, datetime
from urllib.parse import urlencode

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderMute,
    CalendarReminderPreference,
    CalendarReminderTrigger,
)
from app.models.calendar import (
    CalendarEvent,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.calendar_conflict_scan import CalendarConflictWitness
from app.models.calendar_requests import CalendarRequest
from app.models.identity import Child, User
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.models.enums import UserRole
from app.services.modules import ModuleService
from app.services.calendar.access import CalendarError, can_view_event
from app.services.calendar.alert_recipients import (
    event_reminder_member_ids,
    is_event_reminder_recipient,
)
from app.services.calendar.conflict_discovery import (
    ConflictPair,
    current_witness_pair,
)
from app.services.notification_preferences import (
    get_user_notification_settings,
    notification_channel_enabled,
)

MODULE_CALENDAR = "calendar"
CATEGORY_PREFERENCE = {
    "upcoming": "upcoming",
    "calendar_invitation": "invitations",
    "calendar_request": "request_decisions",
    "calendar_change": "changes",
    "calendar_removal": "changes",
    "calendar_cancellation": "cancellations",
    "calendar_conflict": "conflict_alerts",
    "morning_digest": "morning_digest",
    "weekly_digest": "weekly_digest",
}


def active_calendar_user(session: Session, user: User | None, household_id: int) -> bool:
    if user is None or not user.active or user.household_id != household_id:
        return False
    if user.role == UserRole.CHILD:
        child = session.get(Child, user.child_id)
        if child is None or not child.active or child.household_id != household_id:
            return False
    return ModuleService().can_access_module(session, user, MODULE_CALENDAR)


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
            exception = session.scalar(select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event.id,
                CalendarRecurrenceException.household_id == event.household_id,
                CalendarRecurrenceException.original_occurrence_key == original_occurrence_key,
            ))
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


def _conflict_witness_authorized(
    session: Session,
    *,
    notification: Notification,
    user: User,
    link: CalendarNotificationLink,
) -> bool:
    if (
        notification.module_key != MODULE_CALENDAR
        or notification.category != "calendar_conflict"
        or notification.user_id != user.id
        or notification.household_id != user.household_id
        or not active_calendar_user(session, user, notification.household_id)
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


def _invalidate_conflict_notification(
    session: Session,
    *,
    notification: Notification,
    link: CalendarNotificationLink | None,
) -> None:
    if link is not None and link.invalidated_at is None:
        link.invalidated_at = datetime.now(UTC).replace(tzinfo=None)
        link.invalidation_reason = "conflict_no_longer_authorized"
    suppress_calendar_delivery_attempts(session, notification_ids=[notification.id])
    session.flush()


def _request_allowed(session: Session, user: User, request_id: str) -> bool:
    request = session.get(CalendarRequest, request_id)
    return bool(
        request is not None
        and request.household_id == user.household_id
        and (
            user.role in {UserRole.PARENT, UserRole.PARENT_ADMIN}
            or request.requester_user_id == user.id
        )
    )


def calendar_notification_category_enabled(
    session: Session,
    *,
    notification: Notification,
    user: User,
) -> bool:
    preference_name = CATEGORY_PREFERENCE.get(notification.category)
    if preference_name is None:
        return False
    preference = session.get(CalendarReminderPreference, user.id)
    if (
        preference is None
        or preference.household_id != user.household_id
        or not getattr(preference, preference_name, False)
    ):
        return False
    settings = get_user_notification_settings(session, user.id).get(
        MODULE_CALENDAR, {}
    )
    return settings.get(preference_name) is not False


def _trigger_is_current(
    session: Session,
    *,
    notification: Notification,
    user: User,
    link: CalendarNotificationLink,
    effective_event: CalendarEvent | None,
) -> bool:
    if notification.category not in {"upcoming", "morning_digest", "weekly_digest"}:
        return True
    trigger = session.scalar(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.notification_id == notification.id,
            CalendarReminderTrigger.user_id == user.id,
            CalendarReminderTrigger.household_id == user.household_id,
        )
    )
    preference = session.get(CalendarReminderPreference, user.id)
    now = datetime.now(UTC).replace(tzinfo=None)
    if (
        trigger is None
        or preference is None
        or trigger.kind != notification.category
        or trigger.state != "queued"
        or trigger.invalidated_at is not None
        or trigger.expires_at <= now
        or trigger.rule_revision != preference.version
    ):
        return False
    if trigger.event_id is None:
        return notification.category in {"morning_digest", "weekly_digest"}
    root_event = session.get(CalendarEvent, trigger.event_id)
    return bool(
        root_event is not None
        and effective_event is not None
        and root_event.version == trigger.event_version
        and link.event_id == trigger.event_id
        and link.original_occurrence_key == trigger.original_occurrence_key
        and is_event_reminder_recipient(
            session,
            root_event=root_event,
            effective_event=effective_event,
            original_occurrence_key=trigger.original_occurrence_key,
            user=user,
        )
    )


def authorized_link_metadata(
    session: Session,
    *,
    notification: Notification,
    user: User,
) -> tuple[dict | None, str] | None:
    if notification.user_id != user.id or notification.household_id != user.household_id:
        return None
    link = session.get(CalendarNotificationLink, notification.id)
    is_conflict = notification.category == "calendar_conflict"
    if link is None or link.user_id != user.id or link.household_id != user.household_id:
        if is_conflict:
            _invalidate_conflict_notification(
                session, notification=notification, link=link
            )
        return None
    if link.invalidated_at is not None:
        if is_conflict:
            suppress_calendar_delivery_attempts(
                session, notification_ids=[notification.id]
            )
        return None
    if is_conflict and not _conflict_witness_authorized(
        session, notification=notification, user=user, link=link
    ):
        _invalidate_conflict_notification(
            session, notification=notification, link=link
        )
        return None
    if not active_calendar_user(session, user, notification.household_id):
        return None
    if not calendar_notification_category_enabled(
        session, notification=notification, user=user
    ):
        return None
    target: dict | None
    url = ""
    effective_event: CalendarEvent | None = None
    if link.target_kind == "generic_removal":
        target = None
    elif link.target_kind == "calendar_home":
        if link.event_id is not None:
            root_event = session.get(CalendarEvent, link.event_id)
            if root_event is None or not is_event_reminder_recipient(
                session,
                root_event=root_event,
                original_occurrence_key=link.original_occurrence_key,
                user=user,
            ):
                return None
        target = {"kind": "calendar_home"}
        url = "/chore/calendar"
    elif (
        link.target_kind == "calendar_event"
        and link.event_id
        and (effective_event := authorized_event_occurrence(
            session,
            user=user,
            event_id=link.event_id,
            original_occurrence_key=link.original_occurrence_key,
        )) is not None
    ):
        if notification.category in {
            "upcoming",
            "calendar_invitation",
            "calendar_change",
            "calendar_cancellation",
        }:
            root_event = session.get(CalendarEvent, link.event_id)
            if root_event is None or not is_event_reminder_recipient(
                session,
                root_event=root_event,
                effective_event=effective_event,
                original_occurrence_key=link.original_occurrence_key,
                user=user,
            ):
                return None
        target = {"kind": "calendar_event", "event_id": link.event_id}
        query = {"event": link.event_id}
        if link.original_occurrence_key:
            target["original_occurrence_key"] = link.original_occurrence_key
            query["occurrence"] = link.original_occurrence_key
        url = f"/chore/calendar?{urlencode(query)}"
    elif link.target_kind == "calendar_request" and link.request_id and _request_allowed(session, user, link.request_id):
        target = {"kind": "calendar_request", "request_id": link.request_id}
        url = f"/chore/calendar?{urlencode({'request': link.request_id})}"
    else:
        return None
    if not _trigger_is_current(
        session,
        notification=notification,
        user=user,
        link=link,
        effective_event=effective_event,
    ):
        return None
    return {"notification_id": notification.id, "module_key": MODULE_CALENDAR, "link": target}, url


def notification_authorized(session: Session, notification: Notification, user: User) -> bool:
    if notification.category == "calendar_conflict":
        return authorized_link_metadata(
            session, notification=notification, user=user
        ) is not None
    if notification.module_key != MODULE_CALENDAR:
        return notification.user_id == user.id and notification.household_id == user.household_id
    return authorized_link_metadata(session, notification=notification, user=user) is not None


def calendar_notification_delivery_authorized(
    session: Session,
    *,
    notification: Notification,
    user: User,
    channel: str,
) -> bool:
    if not notification_authorized(session, notification, user):
        return False
    settings = get_user_notification_settings(session, user.id).get(
        MODULE_CALENDAR, {}
    )
    if not notification_channel_enabled(settings, channel):
        return False
    preference = session.get(CalendarReminderPreference, user.id)
    if preference is None or preference.household_id != user.household_id:
        return False
    if channel == "browser_push":
        return preference.browser_push_state == "enabled"
    if channel == "native_push":
        return preference.native_push_state == "enabled"
    return channel == "in_app"


def suppress_calendar_delivery_attempts(session: Session, *, notification_ids: list[int]) -> None:
    if not notification_ids:
        return
    rows = session.query(NotificationDeliveryAttempt).filter(
        NotificationDeliveryAttempt.notification_id.in_(notification_ids),
        NotificationDeliveryAttempt.status.in_(("pending", "retry", "processing", "accepted", "receipt_processing")),
    )
    for row in rows:
        row.status = "disabled"
        row.error_message = "policy_disabled"

__all__ = [
    "active_calendar_user",
    "authorized_event_occurrence",
    "authorized_link_metadata",
    "calendar_notification_category_enabled",
    "calendar_notification_delivery_authorized",
    "conflict_pair_recipient_authorized",
    "notification_authorized",
    "suppress_calendar_delivery_attempts",
]
