"""Fresh authorization for Calendar inbox and provider delivery."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlencode

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderPreference,
    CalendarReminderTrigger,
)
from app.models.calendar import (
    CalendarEvent,
)
from app.models.identity import User
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.services.calendar.alert_recipients import is_event_reminder_recipient
from app.services.calendar.alert_target_authorization import (
    active_calendar_user,
    authorized_event_occurrence,
    conflict_notification_authorized,
    conflict_pair_recipient_authorized,
    request_allowed,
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


@dataclass(frozen=True, slots=True)
class CalendarTriggerAuthorizationBatch:
    active_user: bool
    trigger_ids: frozenset[str]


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
    now: datetime | None = None,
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
    clock = (now or datetime.now(UTC)).astimezone(UTC).replace(tzinfo=None)
    if (
        trigger is None
        or preference is None
        or trigger.kind != notification.category
        or trigger.state != "queued"
        or trigger.invalidated_at is not None
        or trigger.expires_at <= clock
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
    mutate_invalid: bool = True,
    now: datetime | None = None,
    read_only: bool = False,
) -> tuple[dict | None, str] | None:
    if notification.user_id != user.id or notification.household_id != user.household_id:
        return None
    link = session.get(CalendarNotificationLink, notification.id)
    is_conflict = notification.category == "calendar_conflict"
    if link is None or link.user_id != user.id or link.household_id != user.household_id:
        if is_conflict and mutate_invalid:
            _invalidate_conflict_notification(
                session, notification=notification, link=link
            )
        return None
    if link.invalidated_at is not None:
        if is_conflict and mutate_invalid:
            suppress_calendar_delivery_attempts(
                session, notification_ids=[notification.id]
            )
        return None
    if is_conflict and not conflict_notification_authorized(
        session,
        notification=notification,
        user=user,
        link=link,
        read_only=read_only,
    ):
        if mutate_invalid:
            _invalidate_conflict_notification(
                session, notification=notification, link=link
            )
        return None
    if not active_calendar_user(
        session,
        user,
        notification.household_id,
        read_only=read_only,
    ):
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
    elif (
        link.target_kind == "calendar_request"
        and link.request_id
        and request_allowed(session, user, link.request_id)
    ):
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
        now=now,
    ):
        return None
    return {"notification_id": notification.id, "module_key": MODULE_CALENDAR, "link": target}, url


def notification_authorized(
    session: Session,
    notification: Notification,
    user: User,
    *,
    mutate_invalid: bool = True,
    now: datetime | None = None,
    read_only: bool = False,
) -> bool:
    if notification.category == "calendar_conflict":
        return authorized_link_metadata(
            session,
            notification=notification,
            user=user,
            mutate_invalid=mutate_invalid,
            now=now,
            read_only=read_only,
        ) is not None
    if notification.module_key != MODULE_CALENDAR:
        return notification.user_id == user.id and notification.household_id == user.household_id
    return authorized_link_metadata(
        session,
        notification=notification,
        user=user,
        mutate_invalid=mutate_invalid,
        now=now,
        read_only=read_only,
    ) is not None


def calendar_notification_delivery_authorized(
    session: Session,
    *,
    notification: Notification,
    user: User,
    channel: str,
    mutate_invalid: bool = True,
    now: datetime | None = None,
    read_only: bool = False,
) -> bool:
    if not notification_authorized(
        session,
        notification,
        user,
        mutate_invalid=mutate_invalid,
        now=now,
        read_only=read_only,
    ):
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


def calendar_trigger_authorized(
    session: Session,
    *,
    trigger: CalendarReminderTrigger,
    user: User,
    preference: CalendarReminderPreference,
    now: datetime,
) -> bool:
    """Read-only current-target authorization for a persisted reminder trigger."""
    return trigger.id in authorize_calendar_trigger_batch(
        session,
        triggers=[trigger],
        user=user,
        preference=preference,
        now=now,
    ).trigger_ids


def authorize_calendar_trigger_batch(
    session: Session,
    *,
    triggers: list[CalendarReminderTrigger],
    user: User,
    preference: CalendarReminderPreference,
    now: datetime,
) -> CalendarTriggerAuthorizationBatch:
    """Authorize a request-local trigger batch with one effective-grant check."""
    current = now.astimezone(UTC) if now.tzinfo else now.replace(tzinfo=UTC)
    if (
        not active_calendar_user(
            session,
            user,
            user.household_id,
            read_only=True,
        )
        or preference.user_id != user.id
        or preference.household_id != user.household_id
    ):
        return CalendarTriggerAuthorizationBatch(False, frozenset())
    authorized: set[str] = set()
    for trigger in triggers:
        expiry = (
            trigger.expires_at.astimezone(UTC)
            if trigger.expires_at.tzinfo
            else trigger.expires_at.replace(tzinfo=UTC)
        )
        if (
            trigger.user_id != user.id
            or trigger.household_id != user.household_id
            or trigger.rule_revision != preference.version
            or expiry <= current
            or (trigger.kind == "upcoming" and not preference.upcoming)
            or (trigger.kind == "morning_digest" and not preference.morning_digest)
            or (trigger.kind == "weekly_digest" and not preference.weekly_digest)
        ):
            continue
        if trigger.event_id is not None:
            root = session.get(CalendarEvent, trigger.event_id)
            effective = authorized_event_occurrence(
                session,
                user=user,
                event_id=trigger.event_id,
                original_occurrence_key=trigger.original_occurrence_key,
            )
            if (
                root is not None
                and effective is not None
                and root.version == trigger.event_version
                and is_event_reminder_recipient(
                    session,
                    root_event=root,
                    effective_event=effective,
                    original_occurrence_key=trigger.original_occurrence_key,
                    user=user,
                )
            ):
                authorized.add(trigger.id)
        elif trigger.request_id is not None:
            if request_allowed(session, user, trigger.request_id):
                authorized.add(trigger.id)
        elif trigger.kind in {"morning_digest", "weekly_digest"}:
            authorized.add(trigger.id)
    return CalendarTriggerAuthorizationBatch(True, frozenset(authorized))


def suppress_calendar_delivery_attempts(session: Session, *, notification_ids: list[int]) -> None:
    if not notification_ids:
        return
    rows = session.query(NotificationDeliveryAttempt).filter(
        NotificationDeliveryAttempt.notification_id.in_(notification_ids),
        NotificationDeliveryAttempt.status.in_(
            ("pending", "retry", "processing", "accepted", "receipt_processing")
        ),
    )
    for row in rows:
        row.status = "disabled"
        row.error_message = "policy_disabled"

__all__ = [
    "active_calendar_user",
    "authorize_calendar_trigger_batch",
    "authorized_event_occurrence",
    "authorized_link_metadata",
    "calendar_notification_category_enabled",
    "calendar_notification_delivery_authorized",
    "calendar_trigger_authorized",
    "conflict_pair_recipient_authorized",
    "notification_authorized",
    "suppress_calendar_delivery_attempts",
]
