"""Explicit parent consent for a child's current Calendar membership export."""

from __future__ import annotations

from datetime import UTC, date, datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def _now() -> datetime:
    return datetime.now(UTC)


class CalendarChildExportGrant(Base):
    __tablename__ = "calendar_child_export_grants"
    __table_args__ = (
        ForeignKeyConstraint(
            ["household_id"], ["households.id"], ondelete="CASCADE"
        ),
        ForeignKeyConstraint(
            ["member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["granting_parent_user_id", "granting_parent_household_id"],
            ["users.id", "users.household_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "household_id",
            "member_id",
            name="uq_calendar_child_export_grant_member",
        ),
        CheckConstraint(
            "version > 0", name="calendar_child_export_grant_version_positive"
        ),
        CheckConstraint(
            "(granting_parent_user_id IS NULL AND "
            "granting_parent_household_id IS NULL) OR "
            "(granting_parent_user_id IS NOT NULL AND "
            "granting_parent_household_id IS NOT NULL AND "
            "granting_parent_household_id = household_id)",
            name="calendar_child_export_grant_parent_scope",
        ),
        CheckConstraint(
            "enabled IN (0, 1) AND "
            "(enabled = 0 OR (granting_parent_user_id IS NOT NULL AND "
            "granting_parent_household_id IS NOT NULL))",
            name="calendar_child_export_grant_enabled_parent",
        ),
        Index(
            "ix_calendar_child_export_grants_household_enabled",
            "household_id",
            "enabled",
        ),
    )

    household_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    member_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    membership_active_from: Mapped[date | None] = mapped_column(
        Date, nullable=True
    )
    granting_parent_user_id: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )
    granting_parent_household_id: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )
    enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )


__all__ = ["CalendarChildExportGrant"]
