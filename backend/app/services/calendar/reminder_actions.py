"""Personal snooze and dismiss mutations. Callers own commit/idempotency."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderMute, CalendarReminderTrigger
from app.models.calendar import CalendarEvent
from app.models.calendar_requests import CalendarRequest
from app.models.enums import UserRole
from app.models.identity import User
from app.models.notifications import NotificationDeliveryAttempt
from app.services.calendar.alert_authorization import active_calendar_user, authorized_event_occurrence
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alert_recipients import is_event_reminder_recipient


class ReminderNotFound(LookupError):
    pass


def owned_trigger(
    session: Session,
    *,
    user: User,
    reminder_id: str,
    now: datetime | None = None,
) -> CalendarReminderTrigger:
    """Resolve a reminder only while its recipient and target remain authorized."""
    row = session.scalar(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.id == reminder_id,
        CalendarReminderTrigger.user_id == user.id,
        CalendarReminderTrigger.household_id == user.household_id,
    ))
    current = now or datetime.now(UTC)
    current = current.astimezone(UTC) if current.tzinfo else current.replace(tzinfo=UTC)
    if row is None or not active_calendar_user(session, user, user.household_id):
        raise ReminderNotFound("Reminder not found.")
    expiry = row.expires_at.replace(tzinfo=UTC) if row.expires_at.tzinfo is None else row.expires_at.astimezone(UTC)
    preference = get_or_create_preferences(session, user=user)
    if (
        expiry <= current
        or row.rule_revision != preference.version
        or (row.kind == "upcoming" and not preference.upcoming)
        or (row.kind == "morning_digest" and not preference.morning_digest)
        or (row.kind == "weekly_digest" and not preference.weekly_digest)
    ):
        raise ReminderNotFound("Reminder not found.")
    if row.event_id is not None:
        root_event = session.get(CalendarEvent, row.event_id)
        event = authorized_event_occurrence(
            session,
            user=user,
            event_id=row.event_id,
            original_occurrence_key=row.original_occurrence_key,
        )
        if (
            event is None
            or root_event is None
            or root_event.version != row.event_version
            or not is_event_reminder_recipient(
                session,
                root_event=root_event,
                effective_event=event,
                original_occurrence_key=row.original_occurrence_key,
                user=user,
            )
        ):
            raise ReminderNotFound("Reminder not found.")
    elif row.request_id is not None:
        request = session.get(CalendarRequest, row.request_id)
        if request is None or request.household_id != user.household_id or not (
            request.requester_user_id == user.id
            or user.role in {UserRole.PARENT, UserRole.PARENT_ADMIN}
        ):
            raise ReminderNotFound("Reminder not found.")
    elif row.kind not in {"morning_digest", "weekly_digest"}:
        raise ReminderNotFound("Reminder not found.")
    return row


def suppress_existing_notification(session: Session, *, trigger: CalendarReminderTrigger, reason: str) -> None:
    if trigger.notification_id is None:
        return
    link = session.get(CalendarNotificationLink, trigger.notification_id)
    now = datetime.now(UTC).replace(tzinfo=None)
    if link is not None and link.invalidated_at is None:
        link.invalidated_at, link.invalidation_reason = now, reason
    for delivery in session.scalars(select(NotificationDeliveryAttempt).where(
        NotificationDeliveryAttempt.notification_id == trigger.notification_id,
        NotificationDeliveryAttempt.status.in_(("pending", "retry", "processing", "accepted", "receipt_processing")),
    )).all():
        delivery.status, delivery.error_message = "disabled", "policy_disabled"


def suppress_deferred_siblings(session: Session, *, trigger: CalendarReminderTrigger, reason: str) -> None:
    now = datetime.now(UTC).replace(tzinfo=None)
    rows = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.user_id == trigger.user_id,
        CalendarReminderTrigger.household_id == trigger.household_id,
        CalendarReminderTrigger.logical_key.like(f"calendar:quiet:{trigger.id}:%"),
        CalendarReminderTrigger.state.in_(("scheduled", "processing")),
    )).all()
    for row in rows:
        row.state = "invalidated"
        row.invalidated_at = now
        row.invalidation_reason = reason
        row.lease_expires_at = None


def snooze_reminder_no_commit(
    session: Session,
    *,
    user: User,
    reminder_id: str,
    until: datetime,
    now: datetime | None = None,
) -> CalendarReminderTrigger:
    current = now or datetime.now(UTC)
    current = current.astimezone(UTC) if current.tzinfo else current.replace(tzinfo=UTC)
    trigger = owned_trigger(session, user=user, reminder_id=reminder_id, now=current)
    until = until.astimezone(UTC) if until.tzinfo else until.replace(tzinfo=UTC)
    expiry = trigger.expires_at.astimezone(UTC) if trigger.expires_at.tzinfo else trigger.expires_at.replace(tzinfo=UTC)
    if until <= current or until >= expiry or trigger.state in {"dismissed", "invalidated", "expired"}:
        raise ValueError("Snooze must be in the future and before the reminder expires.")
    suppress_existing_notification(session, trigger=trigger, reason="snoozed")
    suppress_deferred_siblings(session, trigger=trigger, reason="snoozed")
    trigger.snoozed_until = until.replace(tzinfo=None)
    trigger.due_at = until.replace(tzinfo=None)
    trigger.state, trigger.notification_id, trigger.lease_expires_at = "scheduled", None, None
    session.flush()
    return trigger


def dismiss_reminder_no_commit(
    session: Session,
    *,
    user: User,
    reminder_id: str,
    mute_series: bool,
    now: datetime | None = None,
) -> CalendarReminderTrigger:
    current = now or datetime.now(UTC)
    current = current.astimezone(UTC) if current.tzinfo else current.replace(tzinfo=UTC)
    trigger = owned_trigger(session, user=user, reminder_id=reminder_id, now=current)
    suppress_existing_notification(session, trigger=trigger, reason="dismissed")
    suppress_deferred_siblings(session, trigger=trigger, reason="dismissed")
    trigger.state, trigger.dismissed_at, trigger.lease_expires_at = "dismissed", current, None
    if mute_series and trigger.event_id:
        existing = session.scalar(select(CalendarReminderMute.id).where(
            CalendarReminderMute.user_id == user.id,
            CalendarReminderMute.event_id == trigger.event_id,
        ))
        if existing is None:
            session.add(CalendarReminderMute(
                household_id=user.household_id, user_id=user.id, event_id=trigger.event_id
            ))
    session.flush()
    return trigger


__all__ = [
    "ReminderNotFound",
    "dismiss_reminder_no_commit",
    "owned_trigger",
    "snooze_reminder_no_commit",
    "suppress_deferred_siblings",
]
