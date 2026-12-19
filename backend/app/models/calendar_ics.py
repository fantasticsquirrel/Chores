"""Durable, owner-bound state for reviewed iCalendar imports."""

from __future__ import annotations

from datetime import datetime
import uuid

from sqlalchemy import DateTime, ForeignKey, Index, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, TimestampMixin


def _opaque_id() -> str:
    return str(uuid.uuid4())


class CalendarIcsImportPreview(TimestampMixin, Base):
    __tablename__ = "calendar_ics_import_previews"
    __table_args__ = (
        UniqueConstraint(
            "household_id",
            "owner_user_id",
            "operation_id",
            name="uq_calendar_ics_preview_operation",
        ),
        Index(
            "ix_calendar_ics_preview_owner_expiry",
            "household_id",
            "owner_user_id",
            "expires_at",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_opaque_id)
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False, index=True
    )
    owner_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    operation_id: Mapped[str] = mapped_column(String(200), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    preview_json: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    committed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    commit_operation_id: Mapped[str | None] = mapped_column(String(200))
    commit_request_hash: Mapped[str | None] = mapped_column(String(64))
    commit_result_json: Mapped[str | None] = mapped_column(Text)


CALENDAR_ICS_MODELS = (CalendarIcsImportPreview,)
