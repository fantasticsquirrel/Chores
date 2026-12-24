"""Read-only Calendar projection for direct Android alerts."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
import json

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderPreference,
    CalendarReminderTrigger,
)
from app.models.identity import User
from app.models.notifications import (
    Notification,
    NotificationDeliveryAttempt,
    NotificationPreference,
)
from app.schemas.direct_alerts import DirectAlert
from app.services.calendar.alert_authorization import (
    authorize_calendar_trigger_batch,
    calendar_notification_delivery_authorized,
)
from app.services.direct_alert_times import (
    DIRECT_ALERT_WINDOW,
    aware_utc,
    epoch_millis,
    project_direct_times,
)
from app.services.notification_preferences import notification_channel_enabled

MAX_CALENDAR_DIRECT_CANDIDATES = 768
DirectKeyFactory = Callable[[str, str], str]


def _channels(raw: str) -> set[str]:
    try:
        decoded = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return set()
    if not isinstance(decoded, list):
        return set()
    return {value for value in decoded if isinstance(value, str)}


def _canonical_parent_id(trigger: CalendarReminderTrigger) -> str | None:
    prefix = "calendar:quiet:"
    if not trigger.logical_key.startswith(prefix):
        return None
    parent_id, separator, _ = trigger.logical_key[len(prefix) :].partition(":")
    return parent_id if separator and parent_id else ""


def _quiet_settings(
    settings: dict,
    preference: CalendarReminderPreference,
) -> dict:
    return settings | {
        "quiet_hours_enabled": preference.quiet_enabled,
        "quiet_hours_start": preference.quiet_start,
        "quiet_hours_end": preference.quiet_end,
        "quiet_hours_timezone": preference.quiet_timezone,
    }


def _snooze_identity(
    trigger: CalendarReminderTrigger,
    provenance_notification_id: int | None,
) -> str:
    identity = f"trigger:{trigger.logical_key}"
    if provenance_notification_id is not None:
        identity += f":snooze-notification:{provenance_notification_id}"
    elif trigger.snoozed_until is not None:
        # A user snooze is a new delivery decision. Keep the logical rule key,
        # but add the selected instant so a previously consumed key can re-alert.
        identity += f":snooze:{aware_utc(trigger.snoozed_until).isoformat()}"
    return identity


def _snooze_provenance(
    session: Session,
    *,
    user: User,
    triggers: list[CalendarReminderTrigger],
) -> dict[str, int]:
    """Find real snooze actions even after quiet deferral clears snoozed_until."""
    candidates = list(
        session.execute(
            select(Notification, CalendarNotificationLink)
            .join(
                CalendarNotificationLink,
                CalendarNotificationLink.notification_id == Notification.id,
            )
            .where(
                Notification.user_id == user.id,
                Notification.household_id == user.household_id,
                Notification.module_key == "calendar",
                CalendarNotificationLink.user_id == user.id,
                CalendarNotificationLink.household_id == user.household_id,
                CalendarNotificationLink.invalidation_reason == "snoozed",
            )
            .order_by(Notification.id.desc())
            .limit(MAX_CALENDAR_DIRECT_CANDIDATES)
        ).all()
    )
    result: dict[str, int] = {}
    for trigger in triggers:
        prefix = f"calendar:trigger:{trigger.logical_key}:"
        for notice, _ in candidates:
            if (notice.dedup_key or "").startswith(prefix):
                result[trigger.id] = notice.id
                break
    return result


def _trigger_alerts(
    session: Session,
    *,
    user: User,
    preference: CalendarReminderPreference,
    settings: dict,
    now: datetime,
    key_factory: DirectKeyFactory,
) -> tuple[bool, list[DirectAlert]]:
    clock = now.replace(tzinfo=None)
    rows = list(
        session.scalars(
            select(CalendarReminderTrigger)
            .where(
                CalendarReminderTrigger.user_id == user.id,
                CalendarReminderTrigger.household_id == user.household_id,
                CalendarReminderTrigger.state.in_(("scheduled", "queued")),
                CalendarReminderTrigger.invalidated_at.is_(None),
                CalendarReminderTrigger.expires_at > clock,
                CalendarReminderTrigger.due_at
                >= (now - DIRECT_ALERT_WINDOW).replace(tzinfo=None),
                CalendarReminderTrigger.due_at
                <= (now + DIRECT_ALERT_WINDOW).replace(tzinfo=None),
            )
            .order_by(CalendarReminderTrigger.due_at, CalendarReminderTrigger.id)
            .limit(MAX_CALENDAR_DIRECT_CANDIDATES)
        ).all()
    )
    authorization = authorize_calendar_trigger_batch(
        session,
        triggers=rows,
        user=user,
        preference=preference,
        now=now,
    )
    if not authorization.active_user:
        return False, []

    parent_ids = {
        parent_id
        for trigger in rows
        if (parent_id := _canonical_parent_id(trigger)) is not None and parent_id
    }
    parents = {
        row.id: row
        for row in session.scalars(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.id.in_(parent_ids or {""})
            )
        ).all()
    }
    notification_ids = {
        notification_id
        for trigger in [*rows, *parents.values()]
        if (notification_id := trigger.notification_id) is not None
    }
    notices = {
        row.id: row
        for row in session.scalars(
            select(Notification).where(Notification.id.in_(notification_ids or {-1}))
        ).all()
    }
    snooze_provenance = _snooze_provenance(
        session,
        user=user,
        triggers=list({row.id: row for row in [*rows, *parents.values()]}.values()),
    )
    quiet = _quiet_settings(settings, preference)
    result: list[DirectAlert] = []
    for trigger in rows:
        if trigger.id not in authorization.trigger_ids:
            continue
        if "native_push" not in _channels(trigger.channels_json):
            continue
        if trigger.state == "queued" and aware_utc(trigger.due_at) > now:
            continue
        parent_id = _canonical_parent_id(trigger)
        if parent_id == "":
            continue
        canonical = parents.get(parent_id) if parent_id is not None else trigger
        if (
            canonical is None
            or canonical.user_id != trigger.user_id
            or canonical.household_id != trigger.household_id
            or (
                canonical is not trigger
                and canonical.state in {"dismissed", "invalidated", "expired"}
            )
        ):
            continue
        canonical_notice = notices.get(canonical.notification_id)
        if canonical.notification_id is not None and (
            canonical_notice is None or canonical_notice.read_at is not None
        ):
            continue
        if trigger.state == "queued":
            notice = notices.get(trigger.notification_id)
            if (
                notice is None
                or notice.read_at is not None
                or (
                    notice.expires_at is not None
                    and aware_utc(notice.expires_at) <= now
                )
                or not calendar_notification_delivery_authorized(
                    session,
                    notification=notice,
                    user=user,
                    channel="native_push",
                    mutate_invalid=False,
                    now=now,
                    read_only=True,
                )
            ):
                continue
        projected = project_direct_times(
            due=trigger.snoozed_until or trigger.due_at,
            expires=trigger.expires_at,
            now=now,
            quiet_settings=quiet,
            quiet_timezone=preference.quiet_timezone,
        )
        if projected is None:
            continue
        result.append(
            DirectAlert(
                key=key_factory(
                    "calendar",
                    _snooze_identity(
                        canonical,
                        snooze_provenance.get(canonical.id),
                    ),
                ),
                module="calendar",
                due_ms=epoch_millis(projected[0]),
                expires_ms=epoch_millis(projected[1]),
            )
        )
    return True, result


def _notification_alerts(
    session: Session,
    *,
    user: User,
    preference: CalendarReminderPreference,
    notice_preference: NotificationPreference,
    settings: dict,
    now: datetime,
    key_factory: DirectKeyFactory,
) -> list[DirectAlert]:
    clock = now.replace(tzinfo=None)
    rows = list(
        session.scalars(
            select(Notification)
            .where(
                Notification.user_id == user.id,
                Notification.household_id == user.household_id,
                Notification.module_key == "calendar",
                Notification.read_at.is_(None),
                Notification.created_at
                >= (now - DIRECT_ALERT_WINDOW).replace(tzinfo=None),
                Notification.created_at <= clock,
                or_(Notification.expires_at.is_(None), Notification.expires_at > clock),
            )
            .order_by(Notification.created_at, Notification.id)
            .limit(MAX_CALENDAR_DIRECT_CANDIDATES)
        ).all()
    )
    row_ids = {row.id for row in rows}
    linked_ids = set(
        session.scalars(
            select(CalendarReminderTrigger.notification_id).where(
                CalendarReminderTrigger.notification_id.in_(row_ids or {-1})
            )
        ).all()
    )
    old_ids = {
        row.id
        for row in rows
        if aware_utc(row.created_at) < aware_utc(notice_preference.updated_at)
    }
    previously_native = set(
        session.scalars(
            select(NotificationDeliveryAttempt.notification_id).where(
                NotificationDeliveryAttempt.notification_id.in_(old_ids or {-1}),
                NotificationDeliveryAttempt.channel.like("native:%"),
            )
        ).all()
    )
    quiet = _quiet_settings(settings, preference)
    result: list[DirectAlert] = []
    for notice in rows:
        if notice.id in linked_ids:
            continue
        if notice.id in old_ids and notice.id not in previously_native:
            continue
        if not calendar_notification_delivery_authorized(
            session,
            notification=notice,
            user=user,
            channel="native_push",
            mutate_invalid=False,
            now=now,
            read_only=True,
        ):
            continue
        projected = project_direct_times(
            due=notice.created_at,
            expires=notice.expires_at,
            now=now,
            quiet_settings=quiet,
            quiet_timezone=preference.quiet_timezone,
        )
        if projected is None:
            continue
        result.append(
            DirectAlert(
                key=key_factory("calendar", f"notification:{notice.id}"),
                module="calendar",
                due_ms=epoch_millis(projected[0]),
                expires_ms=epoch_millis(projected[1]),
            )
        )
    return result


def project_calendar_direct_alerts(
    session: Session,
    *,
    user: User,
    preference: CalendarReminderPreference | None,
    notice_preference: NotificationPreference | None,
    settings: dict,
    now: datetime,
    key_factory: DirectKeyFactory,
) -> tuple[bool, list[DirectAlert]]:
    if (
        preference is None
        or preference.household_id != user.household_id
        or preference.native_push_state != "enabled"
        or notice_preference is None
        or not notification_channel_enabled(settings, "native_push")
    ):
        return False, []
    active, trigger_alerts = _trigger_alerts(
        session,
        user=user,
        preference=preference,
        settings=settings,
        now=now,
        key_factory=key_factory,
    )
    if not active:
        return False, []
    return True, trigger_alerts + _notification_alerts(
        session,
        user=user,
        preference=preference,
        notice_preference=notice_preference,
        settings=settings,
        now=now,
        key_factory=key_factory,
    )


__all__ = ["project_calendar_direct_alerts"]
