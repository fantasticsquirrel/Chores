"""Personal Calendar reminder policy. These helpers never commit."""

from __future__ import annotations

from datetime import UTC, datetime
import json
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderPreference,
    CalendarReminderTrigger,
)
from app.models.identity import Household, User
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.schemas.calendar_alerts import CalendarReminderPreferenceChanges, ReminderRuleSchema
from app.services.notification_preferences import notification_channel_enabled

DEFAULT_TIMED_RULES = [{"kind": "offset", "amount": 15, "unit": "minutes", "channels": ["in_app"]}]
DEFAULT_ALL_DAY_RULES = [{"kind": "local_time", "local_time": "18:00", "channels": ["in_app"]}]


def get_or_create_preferences(session: Session, *, user: User) -> CalendarReminderPreference:
    row = session.get(CalendarReminderPreference, user.id)
    if row is not None:
        if row.household_id != user.household_id:
            raise ValueError("Calendar reminder preference scope mismatch.")
        return row
    household = session.get(Household, user.household_id)
    if household is None:
        raise ValueError("Household not found.")
    now = datetime.now(UTC)
    row = CalendarReminderPreference(
        user_id=user.id,
        household_id=user.household_id,
        version=1,
        default_timed_rules_json=json.dumps(DEFAULT_TIMED_RULES, separators=(",", ":"), sort_keys=True),
        default_all_day_rules_json=json.dumps(DEFAULT_ALL_DAY_RULES, separators=(",", ":"), sort_keys=True),
        categories_json="[]",
        quiet_timezone=household.timezone,
        updated_at=now,
    )
    session.add(row)
    session.flush()
    return row


def _decode_list(raw: str) -> list[dict]:
    try:
        value = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return []
    return value if isinstance(value, list) else []


def effective_channel_states(row: CalendarReminderPreference, settings: dict | None = None) -> list[dict[str, str]]:
    settings = settings or {
        "in_app_enabled": True,
        "browser_push_enabled": row.browser_push_state == "enabled",
        "native_push_enabled": row.native_push_state == "enabled",
    }
    in_app = "enabled" if notification_channel_enabled(settings, "in_app") else "disabled"
    browser = row.browser_push_state
    native = row.native_push_state
    if browser == "enabled" and not notification_channel_enabled(settings, "browser_push"):
        browser = "disabled"
    if native == "enabled" and not notification_channel_enabled(settings, "native_push"):
        native = "disabled"
    return [
        {"channel": "in_app", "state": in_app},
        {"channel": "browser_push", "state": browser},
        {"channel": "native_push", "state": native},
    ]


def pack_preferences(row: CalendarReminderPreference, *, settings: dict | None = None) -> dict:
    return {
        "version": row.version,
        "default_timed_rules": _decode_list(row.default_timed_rules_json),
        "default_all_day_rules": _decode_list(row.default_all_day_rules_json),
        "categories": _decode_list(row.categories_json),
        "invitations": row.invitations,
        "upcoming": row.upcoming,
        "request_decisions": row.request_decisions,
        "changes": row.changes,
        "cancellations": row.cancellations,
        "conflict_alerts": row.conflict_alerts,
        "morning_digest": row.morning_digest,
        "weekly_digest": row.weekly_digest,
        "quiet_hours": {"enabled": row.quiet_enabled, "start": row.quiet_start, "end": row.quiet_end, "timezone": row.quiet_timezone},
        "channel_states": effective_channel_states(row, settings),
    }


def apply_preference_changes(
    session: Session,
    *,
    user: User,
    expected_version: int,
    changes: CalendarReminderPreferenceChanges,
) -> CalendarReminderPreference:
    row = get_or_create_preferences(session, user=user)
    if row.version != expected_version:
        raise StalePreferenceVersion(row.version)
    values = changes.model_dump(exclude_unset=True, exclude_none=True)
    for key in ("default_timed_rules", "default_all_day_rules"):
        if key in values:
            rules = [ReminderRuleSchema.model_validate(item).model_dump(exclude_none=True) for item in values.pop(key)]
            setattr(row, f"{key}_json", json.dumps(rules, separators=(",", ":"), sort_keys=True))
    if "categories" in values:
        row.categories_json = json.dumps(values.pop("categories"), separators=(",", ":"), sort_keys=True)
    quiet = values.pop("quiet_hours", None)
    if quiet:
        try:
            ZoneInfo(quiet["timezone"])
        except ZoneInfoNotFoundError as exc:
            raise ValueError("Unknown quiet-hours timezone.") from exc
        row.quiet_enabled, row.quiet_start, row.quiet_end, row.quiet_timezone = quiet["enabled"], quiet["start"], quiet["end"], quiet["timezone"]
    for key, value in values.items():
        setattr(row, key, value)
    row.version += 1
    row.updated_at = datetime.now(UTC)
    _invalidate_previous_rules(session, user=user, current_version=row.version)
    _invalidate_obsolete_notifications(session, user=user, preference=row)
    session.flush()
    return row


def _invalidate_previous_rules(session: Session, *, user: User, current_version: int) -> None:
    from app.services.calendar.alert_authorization import suppress_calendar_delivery_attempts

    now = datetime.now(UTC).replace(tzinfo=None)
    notification_ids: list[int] = []
    rows = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.user_id == user.id,
        CalendarReminderTrigger.household_id == user.household_id,
        CalendarReminderTrigger.rule_revision != current_version,
        CalendarReminderTrigger.state.in_(("scheduled", "processing", "queued")),
    )).all()
    for trigger in rows:
        trigger.state = "invalidated"
        trigger.invalidated_at = now
        trigger.invalidation_reason = "rule_changed"
        trigger.lease_expires_at = None
        if trigger.notification_id is not None:
            link = session.get(CalendarNotificationLink, trigger.notification_id)
            if link is not None and link.invalidated_at is None:
                link.invalidated_at = now
                link.invalidation_reason = "rule_changed"
            notification_ids.append(trigger.notification_id)
    suppress_calendar_delivery_attempts(session, notification_ids=notification_ids)


def _invalidate_obsolete_notifications(
    session: Session,
    *,
    user: User,
    preference: CalendarReminderPreference,
) -> None:
    from app.services.calendar.alert_authorization import (
        calendar_notification_category_enabled,
    )

    now = datetime.now(UTC).replace(tzinfo=None)
    links = session.scalars(
        select(CalendarNotificationLink).where(
            CalendarNotificationLink.user_id == user.id,
            CalendarNotificationLink.household_id == user.household_id,
            CalendarNotificationLink.invalidated_at.is_(None),
        )
    ).all()
    for link in links:
        notification = session.get(Notification, link.notification_id)
        if notification is None:
            continue
        if not calendar_notification_category_enabled(
            session, notification=notification, user=user
        ):
            link.invalidated_at = now
            link.invalidation_reason = "category_disabled"
            for attempt in session.scalars(
                select(NotificationDeliveryAttempt).where(
                    NotificationDeliveryAttempt.notification_id == notification.id,
                    NotificationDeliveryAttempt.status.in_(
                        ("pending", "retry", "processing", "accepted", "receipt_processing")
                    ),
                )
            ).all():
                attempt.status = "disabled"
                attempt.error_message = "policy_disabled"
            continue
        disabled_prefixes = []
        if preference.browser_push_state != "enabled":
            disabled_prefixes.append("push:%")
        if preference.native_push_state != "enabled":
            disabled_prefixes.append("native:%")
        for prefix in disabled_prefixes:
            for attempt in session.scalars(
                select(NotificationDeliveryAttempt).where(
                    NotificationDeliveryAttempt.notification_id == notification.id,
                    NotificationDeliveryAttempt.channel.like(prefix),
                    NotificationDeliveryAttempt.status.in_(
                        ("pending", "retry", "processing", "accepted", "receipt_processing")
                    ),
                )
            ).all():
                attempt.status = "disabled"
                attempt.error_message = "policy_disabled"


def sync_preferences_from_compatibility(
    session: Session,
    *,
    user: User,
    settings: dict,
) -> CalendarReminderPreference:
    row = get_or_create_preferences(session, user=user)
    row.browser_push_state = "enabled" if settings.get("browser_push_enabled") is True else "disabled"
    row.native_push_state = "enabled" if settings.get("native_push_enabled") is True else "disabled"
    for key in (
        "invitations", "upcoming", "request_decisions", "changes", "cancellations",
        "conflict_alerts", "morning_digest", "weekly_digest",
    ):
        if key in settings:
            setattr(row, key, bool(settings[key]))
    if "quiet_hours_enabled" in settings:
        row.quiet_enabled = bool(settings["quiet_hours_enabled"])
    row.quiet_start = str(settings.get("quiet_hours_start", row.quiet_start))
    row.quiet_end = str(settings.get("quiet_hours_end", row.quiet_end))
    timezone = str(settings.get("quiet_hours_timezone", row.quiet_timezone))
    try:
        ZoneInfo(timezone)
    except ZoneInfoNotFoundError as exc:
        raise ValueError("Unknown quiet-hours timezone.") from exc
    row.quiet_timezone = timezone
    row.version += 1
    row.updated_at = datetime.now(UTC)
    _invalidate_previous_rules(session, user=user, current_version=row.version)
    _invalidate_obsolete_notifications(session, user=user, preference=row)
    session.flush()
    return row


class StalePreferenceVersion(ValueError):
    def __init__(self, current_version: int):
        super().__init__("Calendar reminder preferences changed.")
        self.current_version = current_version
