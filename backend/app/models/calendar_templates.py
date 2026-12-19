"""Owner-bound reusable defaults for new personal Calendar events."""

from __future__ import annotations

from datetime import UTC, datetime
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def _opaque_id() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(UTC)


class CalendarTemplate(Base):
    __tablename__ = "calendar_templates"
    __table_args__ = (
        ForeignKeyConstraint(
            ["household_id"], ["households.id"], ondelete="CASCADE"
        ),
        ForeignKeyConstraint(
            ["owner_user_id", "household_id"],
            ["users.id", "users.household_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "household_id",
            "owner_user_id",
            "name_key",
            name="uq_calendar_template_owner_name",
        ),
        CheckConstraint("version > 0", name="calendar_template_version_positive"),
        CheckConstraint(
            "all_day IN (0, 1) AND "
            "((all_day = 1 AND duration_minutes IS NULL) OR "
            "(all_day = 0 AND duration_minutes IS NOT NULL AND "
            "duration_minutes BETWEEN 1 AND 10080))",
            name="calendar_template_duration_shape",
        ),
        Index(
            "ix_calendar_templates_owner",
            "household_id",
            "owner_user_id",
            "created_at",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=_opaque_id
    )
    household_id: Mapped[int] = mapped_column(Integer, nullable=False)
    owner_user_id: Mapped[int] = mapped_column(Integer, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    name_key: Mapped[str] = mapped_column(String(100), nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    tags_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    all_day: Mapped[bool] = mapped_column(Boolean, nullable=False)
    duration_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    reminder_rules_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )


CALENDAR_TEMPLATE_MODELS = (CalendarTemplate,)


__all__ = ["CALENDAR_TEMPLATE_MODELS", "CalendarTemplate"]
