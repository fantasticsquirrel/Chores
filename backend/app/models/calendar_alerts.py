"""Calendar reminder preferences, due triggers, and authorized inbox links."""

from __future__ import annotations

from datetime import datetime
import uuid

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, TimestampMixin


def _opaque_id() -> str:
    return str(uuid.uuid4())


class CalendarReminderPreference(TimestampMixin, Base):
    __tablename__ = "calendar_reminder_preferences"
    __table_args__ = (
        CheckConstraint("version > 0", name="calendar_reminder_preference_version_positive"),
        CheckConstraint(
            "browser_push_state IN ('enabled','disabled','permission_denied','unavailable')",
            name="calendar_browser_push_state",
        ),
        CheckConstraint(
            "native_push_state IN ('enabled','disabled','permission_denied','unavailable')",
            name="calendar_native_push_state",
        ),
    )

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    household_id: Mapped[int] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), nullable=False, index=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    default_timed_rules_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    default_all_day_rules_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    categories_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    invitations: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    upcoming: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    request_decisions: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    changes: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    cancellations: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    conflict_alerts: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    morning_digest: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    weekly_digest: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    quiet_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    quiet_start: Mapped[str] = mapped_column(String(5), nullable=False, default="21:00")
    quiet_end: Mapped[str] = mapped_column(String(5), nullable=False, default="07:00")
    quiet_timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    browser_push_state: Mapped[str] = mapped_column(String(24), nullable=False, default="disabled")
    native_push_state: Mapped[str] = mapped_column(String(24), nullable=False, default="disabled")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class CalendarReminderMute(TimestampMixin, Base):
    __tablename__ = "calendar_reminder_mutes"
    __table_args__ = (UniqueConstraint("user_id", "event_id", name="uq_calendar_reminder_mute_user_event"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_opaque_id)
    household_id: Mapped[int] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    event_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)


class CalendarReminderTrigger(TimestampMixin, Base):
    __tablename__ = "calendar_reminder_triggers"
    __table_args__ = (
        UniqueConstraint("logical_key", name="uq_calendar_reminder_trigger_logical_key"),
        CheckConstraint(
            "state IN ('scheduled','processing','queued','dismissed','invalidated','expired')",
            name="calendar_reminder_trigger_state",
        ),
        Index("ix_calendar_reminder_due", "state", "due_at", "lease_expires_at"),
        Index("ix_calendar_reminder_event_user", "household_id", "event_id", "user_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_opaque_id)
    household_id: Mapped[int] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    event_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    request_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    original_occurrence_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, default="upcoming")
    channels_json: Mapped[str] = mapped_column(Text, nullable=False, default='["in_app"]')
    logical_key: Mapped[str] = mapped_column(String(255), nullable=False)
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    event_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rule_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    state: Mapped[str] = mapped_column(String(24), nullable=False, default="scheduled", index=True)
    snoozed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    invalidated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    invalidation_reason: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    notification_id: Mapped[int | None] = mapped_column(ForeignKey("notifications.id", ondelete="SET NULL"), nullable=True, index=True)


class CalendarNotificationLink(TimestampMixin, Base):
    __tablename__ = "calendar_notification_links"
    __table_args__ = (
        CheckConstraint(
            "target_kind IN ('calendar_event','calendar_request','calendar_home','generic_removal')",
            name="calendar_notification_target_kind",
        ),
        Index("ix_calendar_notification_target", "household_id", "target_kind", "event_id", "request_id"),
    )

    notification_id: Mapped[int] = mapped_column(ForeignKey("notifications.id", ondelete="CASCADE"), primary_key=True)
    household_id: Mapped[int] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    target_kind: Mapped[str] = mapped_column(String(32), nullable=False)
    event_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    request_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    original_occurrence_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    invalidated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    invalidation_reason: Mapped[str] = mapped_column(String(64), nullable=False, default="")


class CalendarAlertOperation(TimestampMixin, Base):
    __tablename__ = "calendar_alert_operations"
    __table_args__ = (UniqueConstraint("user_id", "action", "operation_id", name="uq_calendar_alert_operation"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    action: Mapped[str] = mapped_column(String(40), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    response_json: Mapped[str] = mapped_column(Text, nullable=False)


class CalendarAlertRefreshState(Base):
    __tablename__ = "calendar_alert_refresh_state"
    __table_args__ = (
        CheckConstraint(
            "stream IN ('events','digest_users')",
            name="calendar_alert_refresh_stream",
        ),
    )

    stream: Mapped[str] = mapped_column(String(32), primary_key=True)
    cursor: Mapped[str | None] = mapped_column(String(128), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


CALENDAR_ALERT_MODELS = (
    CalendarReminderPreference,
    CalendarReminderMute,
    CalendarReminderTrigger,
    CalendarNotificationLink,
    CalendarAlertOperation,
    CalendarAlertRefreshState,
)
