"""Permanent, transactional suppression of Calendar alert work on shutdown."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.notifications import Notification, NotificationDeliveryAttempt

_PENDING_TRIGGER_STATES = ("scheduled", "processing", "queued")
_OUTSTANDING_DELIVERY_STATES = (
    "pending",
    "retry",
    "processing",
    "accepted",
    "receipt_processing",
)


def _scope(model: type, household_id: int | None, user_id: int | None) -> list:
    conditions = []
    if household_id is not None:
        conditions.append(model.household_id == household_id)
    if user_id is not None:
        conditions.append(model.user_id == user_id)
    return conditions


def _validate_scope(
    *, household_id: int | None, user_id: int | None, reason: str
) -> None:
    if user_id is not None and household_id is None:
        raise ValueError("A Calendar user shutdown requires household scope.")
    if reason == "module_disabled":
        if user_id is not None:
            raise ValueError("Module disable shutdown cannot target one user.")
        return
    if reason == "module_access_removed":
        if household_id is None or user_id is None:
            raise ValueError("Module access removal requires one household user.")
        return
    raise ValueError("Invalid Calendar shutdown reason.")


def suppress_calendar_for_shutdown(
    session: Session,
    *,
    household_id: int | None,
    user_id: int | None,
    reason: str,
) -> None:
    """Suppress scoped Calendar alerts without committing or deleting history."""
    _validate_scope(household_id=household_id, user_id=user_id, reason=reason)
    now = datetime.now(UTC).replace(tzinfo=None)
    trigger_scope = _scope(CalendarReminderTrigger, household_id, user_id)
    link_scope = _scope(CalendarNotificationLink, household_id, user_id)
    notification_scope = _scope(Notification, household_id, user_id)

    session.execute(
        update(CalendarReminderTrigger)
        .where(
            *trigger_scope,
            CalendarReminderTrigger.state.in_(_PENDING_TRIGGER_STATES),
        )
        .values(
            state="invalidated",
            invalidated_at=now,
            invalidation_reason=reason,
            lease_expires_at=None,
        ),
        execution_options={"synchronize_session": "fetch"},
    )
    session.execute(
        update(CalendarNotificationLink)
        .where(
            *link_scope,
            CalendarNotificationLink.invalidated_at.is_(None),
        )
        .values(invalidated_at=now, invalidation_reason=reason),
        execution_options={"synchronize_session": "fetch"},
    )
    session.execute(
        update(Notification)
        .where(
            *notification_scope,
            Notification.module_key == "calendar",
            Notification.in_app_visible.is_(True),
        )
        .values(in_app_visible=False),
        execution_options={"synchronize_session": "fetch"},
    )

    notification_ids = select(Notification.id).where(
        *notification_scope,
        Notification.module_key == "calendar",
    )
    session.execute(
        update(NotificationDeliveryAttempt)
        .where(
            NotificationDeliveryAttempt.notification_id.in_(notification_ids),
            NotificationDeliveryAttempt.status.in_(_OUTSTANDING_DELIVERY_STATES),
        )
        .values(status="disabled", error_message="policy_disabled"),
        execution_options={"synchronize_session": "fetch"},
    )
    session.flush()


__all__ = ["suppress_calendar_for_shutdown"]
