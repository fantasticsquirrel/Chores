"""Durable progress and deduplication for daily Calendar conflict scans."""

from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, TimestampMixin


class CalendarConflictScanState(Base):
    __tablename__ = "calendar_conflict_scan_state"
    __table_args__ = (
        CheckConstraint(
            "failure_count >= 0",
            name="calendar_conflict_scan_failure_count_nonnegative",
        ),
        Index(
            "ix_calendar_conflict_scan_due",
            "next_due_at",
            "last_completed_at",
            "household_id",
        ),
    )

    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True
    )
    scan_local_date: Mapped[date] = mapped_column(Date, nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    timezone_version: Mapped[str] = mapped_column(String(64), nullable=False)
    cursor: Mapped[str | None] = mapped_column(String(255), nullable=True)
    failure_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    retry_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_failure_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_error_code: Mapped[str] = mapped_column(
        String(64), nullable=False, default=""
    )
    last_completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    next_due_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


class CalendarConflictWitness(TimestampMixin, Base):
    __tablename__ = "calendar_conflict_witnesses"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["users.id", "users.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["left_event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["right_event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "household_id",
            "user_id",
            "left_event_id",
            "left_occurrence_key",
            "right_event_id",
            "right_occurrence_key",
            name="uq_calendar_conflict_witness_pair",
        ),
        CheckConstraint(
            "disposition IN ('acknowledged','notified')",
            name="calendar_conflict_witness_disposition",
        ),
        CheckConstraint(
            "left_event_id < right_event_id OR "
            "(left_event_id = right_event_id AND "
            "left_occurrence_key < right_occurrence_key)",
            name="calendar_conflict_witness_canonical_order",
        ),
        Index(
            "ix_calendar_conflict_witness_expiry",
            "expires_at",
            "household_id",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(Integer, nullable=False)
    left_event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    left_occurrence_key: Mapped[str] = mapped_column(String(128), nullable=False)
    right_event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    right_occurrence_key: Mapped[str] = mapped_column(String(128), nullable=False)
    disposition: Mapped[str] = mapped_column(String(16), nullable=False)
    notification_id: Mapped[int | None] = mapped_column(
        ForeignKey("notifications.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


CALENDAR_CONFLICT_SCAN_MODELS = (
    CalendarConflictScanState,
    CalendarConflictWitness,
)


__all__ = [
    "CALENDAR_CONFLICT_SCAN_MODELS",
    "CalendarConflictScanState",
    "CalendarConflictWitness",
]
