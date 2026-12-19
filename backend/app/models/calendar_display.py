"""Calendar paired-display grants and short-lived pairing state."""

from __future__ import annotations

from datetime import datetime
import uuid

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, TimestampMixin


def _opaque_id() -> str:
    return str(uuid.uuid4())


class CalendarDisplay(TimestampMixin, Base):
    __tablename__ = "calendar_displays"
    __table_args__ = (
        CheckConstraint("version > 0", name="calendar_display_version_positive"),
        CheckConstraint("policy_version > 0", name="calendar_display_policy_version_positive"),
        CheckConstraint(
            "status IN ('active','revoked')", name="calendar_display_status"
        ),
        Index("ix_calendar_display_household_status", "household_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_opaque_id)
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False, index=True
    )
    approved_by_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    policy_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    policy_json: Mapped[str] = mapped_column(Text, nullable=False)
    feed_item_salt: Mapped[str] = mapped_column(String(64), nullable=False)
    credential_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    previous_credential_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    previous_credential_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    credential_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    last_contact_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class CalendarDisplayPairing(TimestampMixin, Base):
    __tablename__ = "calendar_display_pairings"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending','approved','exchanged','expired')",
            name="calendar_display_pairing_status",
        ),
        Index("ix_calendar_display_pairing_status_expiry", "status", "expires_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_opaque_id)
    user_code_hash: Mapped[str] = mapped_column(
        String(64), nullable=False, unique=True, index=True
    )
    challenge_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    device_name: Mapped[str] = mapped_column(String(80), nullable=False)
    capabilities_json: Mapped[str] = mapped_column(Text, nullable=False)
    preview_policy_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    approved_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    household_id: Mapped[int | None] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=True, index=True
    )
    display_id: Mapped[str | None] = mapped_column(
        ForeignKey("calendar_displays.id", ondelete="CASCADE"), nullable=True, unique=True
    )
    exchange_token_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    exchange_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    exchange_consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_poll_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CalendarDisplayOperation(TimestampMixin, Base):
    __tablename__ = "calendar_display_operations"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "action", "operation_id", name="uq_calendar_display_operation"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    action: Mapped[str] = mapped_column(String(40), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    response_json: Mapped[str] = mapped_column(Text, nullable=False)


class CalendarDisplayRateAttempt(TimestampMixin, Base):
    __tablename__ = "calendar_display_rate_attempts"
    __table_args__ = (
        CheckConstraint(
            "bucket IN ('pair_start','code_lookup','pair_poll','device_feed')",
            name="calendar_display_rate_bucket",
        ),
        Index(
            "ix_calendar_display_rate_window", "bucket", "key_hash", "created_at"
        ),
        Index("ix_calendar_display_rate_created_at", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    bucket: Mapped[str] = mapped_column(String(24), nullable=False)
    key_hash: Mapped[str] = mapped_column(String(64), nullable=False)


CALENDAR_DISPLAY_MODELS = (
    CalendarDisplay,
    CalendarDisplayPairing,
    CalendarDisplayOperation,
    CalendarDisplayRateAttempt,
)
