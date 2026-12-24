"""Read-only projection of currently authorized alerts for direct Android delivery."""

from __future__ import annotations

from datetime import UTC, datetime
import hashlib

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar_alerts import CalendarReminderPreference
from app.models.enums import UserRole
from app.models.identity import AuthSession, User
from app.models.notifications import (
    Notification,
    NotificationDeliveryAttempt,
    NotificationPreference,
)
from app.schemas.direct_alerts import DirectAlert, DirectAlertModule, DirectAlertSnapshot
from app.services.direct_alert_times import (
    DIRECT_ALERT_WINDOW,
    aware_utc,
    epoch_millis,
    project_direct_times,
)
from app.services.direct_calendar_alerts import project_calendar_direct_alerts
from app.services.modules import ModuleService
from app.services.notification_preferences import (
    get_user_notification_settings,
    notification_channel_enabled,
)

MAX_ALERTS = 256
MAX_CANDIDATES_PER_SOURCE = 768
WINDOW = DIRECT_ALERT_WINDOW
_BINDING_DOMAIN = b"family-manager.direct-alert.binding.v1\0"
_KEY_DOMAIN = b"family-manager.direct-alert.key.v1\0"


def direct_alert_key(module: DirectAlertModule, identity: str) -> str:
    return hashlib.sha256(
        _KEY_DOMAIN + module.encode("ascii") + b"\0" + identity.encode("utf-8")
    ).hexdigest()


def _binding(token_hash: str) -> str:
    return hashlib.sha256(_BINDING_DOMAIN + token_hash.encode("ascii")).hexdigest()


def _native_applicability_proven(
    session: Session,
    *,
    notification: Notification,
    preference: NotificationPreference,
) -> bool:
    if aware_utc(notification.created_at) >= aware_utc(preference.updated_at):
        return True
    return session.scalar(
        select(NotificationDeliveryAttempt.id)
        .where(
            NotificationDeliveryAttempt.notification_id == notification.id,
            NotificationDeliveryAttempt.channel.like("native:%"),
        )
        .limit(1)
    ) is not None


def _notification_alerts(
    session: Session,
    *,
    user: User,
    module: DirectAlertModule,
    preference: NotificationPreference,
    settings: dict,
    now: datetime,
) -> list[DirectAlert]:
    clock = now.replace(tzinfo=None)
    rows = session.scalars(
        select(Notification)
        .where(
            Notification.user_id == user.id,
            Notification.household_id == user.household_id,
            Notification.module_key == module,
            Notification.read_at.is_(None),
            Notification.created_at >= (now - WINDOW).replace(tzinfo=None),
            Notification.created_at <= clock,
            or_(Notification.expires_at.is_(None), Notification.expires_at > clock),
        )
        .order_by(Notification.created_at, Notification.id)
        .limit(MAX_CANDIDATES_PER_SOURCE)
    ).all()
    result: list[DirectAlert] = []
    for notice in rows:
        if not _native_applicability_proven(
            session, notification=notice, preference=preference
        ):
            continue
        if user.role == UserRole.CHILD and notice.child_id not in {None, user.child_id}:
            continue
        category_setting = {
            "approval": "approval_notifications_enabled",
            "due_soon": "due_soon_enabled",
            "reminder": "daily_digest_enabled",
        }.get(notice.category)
        if category_setting is None or settings.get(category_setting) is False:
            continue
        projected = project_direct_times(
            due=notice.created_at,
            expires=notice.expires_at,
            now=now,
            quiet_settings=settings,
            quiet_timezone=str(settings.get("quiet_hours_timezone") or "UTC"),
        )
        if projected is None:
            continue
        result.append(
            DirectAlert(
                key=direct_alert_key(module, f"notification:{notice.id}"),
                module=module,
                due_ms=epoch_millis(projected[0]),
                expires_ms=epoch_millis(projected[1]),
            )
        )
    return result


def build_direct_alert_snapshot(
    session: Session,
    *,
    user: User,
    auth_session: AuthSession,
    now: datetime | None = None,
) -> DirectAlertSnapshot:
    current = aware_utc(now or datetime.now(UTC))
    valid_until = min(current + WINDOW, aware_utc(auth_session.expires_at))
    if not user.active:
        return DirectAlertSnapshot(
            user_id=user.id,
            household_id=user.household_id,
            binding=_binding(auth_session.token_hash),
            now_ms=epoch_millis(current),
            valid_until_ms=epoch_millis(valid_until),
            enabled=[],
            alerts=[],
        )
    settings_by_module = get_user_notification_settings(session, user.id)
    module_service = ModuleService()
    enabled: list[DirectAlertModule] = []
    alerts: list[DirectAlert] = []

    calendar_preference = session.get(CalendarReminderPreference, user.id)
    calendar_notice_preference = session.get(NotificationPreference, (user.id, "calendar"))
    calendar_settings = settings_by_module.get("calendar", {})
    calendar_enabled, calendar_alerts = project_calendar_direct_alerts(
        session,
        user=user,
        preference=calendar_preference,
        notice_preference=calendar_notice_preference,
        settings=calendar_settings,
        now=current,
        key_factory=direct_alert_key,
    )
    if calendar_enabled:
        enabled.append("calendar")
        alerts.extend(calendar_alerts)

    chore_preference = session.get(NotificationPreference, (user.id, "chores"))
    chore_settings = settings_by_module.get("chores", {})
    chores_enabled = bool(
        module_service.can_access_module_read_only(session, user, "chores")
        and chore_preference is not None
        and notification_channel_enabled(chore_settings, "native_push")
    )
    if chores_enabled:
        enabled.append("chores")
        alerts.extend(
            _notification_alerts(
                session,
                user=user,
                module="chores",
                preference=chore_preference,
                settings=chore_settings,
                now=current,
            )
        )

    # A quiet-hour replica and its queued source share a key. Prefer the later
    # due projection so a queued catch-up cannot bypass the quiet-hours delay.
    unique: dict[str, DirectAlert] = {}
    for alert in alerts:
        previous = unique.get(alert.key)
        if previous is None or alert.due_ms > previous.due_ms:
            unique[alert.key] = alert
    ordered = sorted(unique.values(), key=lambda item: (item.due_ms, item.key))[
        :MAX_ALERTS
    ]
    return DirectAlertSnapshot(
        user_id=user.id,
        household_id=user.household_id,
        binding=_binding(auth_session.token_hash),
        now_ms=epoch_millis(current),
        valid_until_ms=epoch_millis(valid_until),
        enabled=enabled,
        alerts=ordered,
    )


__all__ = ["build_direct_alert_snapshot", "direct_alert_key"]
