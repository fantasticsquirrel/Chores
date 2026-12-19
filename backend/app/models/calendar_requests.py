from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


REQUEST_KINDS = ("new_event", "promote_event", "change_event", "cancel_event")
REQUEST_STATES = (
    "pending",
    "approved",
    "declined",
    "withdrawn",
    "changes_requested",
    "expired",
)


def _utcnow() -> datetime:
    return datetime.now(UTC)


class CalendarRequest(Base):
    __tablename__ = "calendar_requests"
    __table_args__ = (
        UniqueConstraint("id", "household_id", name="uq_calendar_requests_id_household"),
        ForeignKeyConstraint(
            ["requester_user_id", "household_id"],
            ["users.id", "users.household_id"],
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["requester_member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["source_event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["published_event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "kind IN ('new_event','promote_event','change_event','cancel_event')",
            name="calendar_request_kind",
        ),
        CheckConstraint(
            "state IN ('pending','approved','declined','withdrawn','changes_requested','expired')",
            name="calendar_request_state",
        ),
        CheckConstraint("version > 0", name="calendar_request_positive_version"),
        CheckConstraint(
            "(kind = 'new_event' AND source_event_id IS NULL AND source_event_version IS NULL) "
            "OR (kind != 'new_event' AND source_event_id IS NOT NULL AND source_event_version IS NOT NULL)",
            name="calendar_request_source_shape",
        ),
        UniqueConstraint("published_event_id", name="uq_calendar_requests_published_event"),
        Index(
            "ix_calendar_requests_household_state_start",
            "household_id",
            "state",
            "proposal_start_at",
            "id",
        ),
        Index(
            "ix_calendar_requests_requester_state",
            "household_id",
            "requester_member_id",
            "state",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=lambda: str(uuid4())
    )
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False
    )
    requester_user_id: Mapped[int] = mapped_column(nullable=False)
    requester_member_id: Mapped[str] = mapped_column(String(128), nullable=False)
    requester_display_name: Mapped[str] = mapped_column(String(255), nullable=False)
    requester_accent: Mapped[str] = mapped_column(String(32), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    state: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    source_event_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    source_event_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    original_occurrence_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    recurrence_scope: Mapped[str | None] = mapped_column(String(24), nullable=True)
    proposal: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    proposal_start_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    requester_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    decision_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    decided_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    published_event_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow
    )


class CalendarRequestRevision(Base):
    __tablename__ = "calendar_request_revisions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["request_id", "household_id"],
            ["calendar_requests.id", "calendar_requests.household_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "request_id", "version", name="uq_calendar_request_revisions_version"
        ),
        CheckConstraint("version > 0", name="calendar_request_revision_positive_version"),
        Index(
            "ix_calendar_request_revisions_request_created",
            "request_id",
            "created_at",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[str] = mapped_column(String(36), nullable=False)
    household_id: Mapped[int] = mapped_column(nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    proposal: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    requester_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    submitted_by_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class CalendarRequestOperation(Base):
    __tablename__ = "calendar_request_operations"
    __table_args__ = (
        ForeignKeyConstraint(
            ["request_id", "household_id"],
            ["calendar_requests.id", "calendar_requests.household_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "household_id",
            "actor_user_id",
            "action",
            "operation_id",
            name="uq_calendar_request_operations_actor_action",
        ),
        CheckConstraint(
            "completed_at IS NULL OR response_json IS NOT NULL",
            name="calendar_request_operation_completed_response",
        ),
        Index(
            "ix_calendar_request_operations_request",
            "request_id",
            "completed_at",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = mapped_column(nullable=False)
    actor_user_id: Mapped[int] = mapped_column(nullable=False)
    action: Mapped[str] = mapped_column(String(40), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    request_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    response_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
