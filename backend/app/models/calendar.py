from __future__ import annotations

from datetime import UTC, date, datetime
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(UTC)


class CalendarMember(Base):
    __tablename__ = "calendar_members"
    __table_args__ = (
        UniqueConstraint("id", "household_id", name="uq_calendar_members_id_household"),
        UniqueConstraint("household_id", "user_id", name="uq_calendar_members_household_user"),
        UniqueConstraint("household_id", "child_id", name="uq_calendar_members_household_child"),
        CheckConstraint("kind IN ('parent','child')", name="calendar_member_kind"),
        CheckConstraint(
            "(kind='parent' AND user_id IS NOT NULL AND child_id IS NULL) OR "
            "(kind='child' AND user_id IS NULL AND child_id IS NOT NULL)",
            name="calendar_member_subject",
        ),
        Index("ix_calendar_members_household_active", "household_id", "active_until"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(12), nullable=False)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=True
    )
    child_id: Mapped[int | None] = mapped_column(
        ForeignKey("children.id", ondelete="CASCADE"), nullable=True
    )
    display_name: Mapped[str] = mapped_column(String(255), nullable=False)
    accent: Mapped[str] = mapped_column(String(7), nullable=False)
    active_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    active_until: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarMemberWindow(Base):
    __tablename__ = "calendar_member_windows"
    __table_args__ = (
        ForeignKeyConstraint(
            ["member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "member_id", "active_from", name="uq_calendar_member_window_start"
        ),
        CheckConstraint(
            "active_until IS NULL OR active_until >= active_from",
            name="calendar_member_window_order",
        ),
        Index(
            "ix_calendar_member_windows_household_range",
            "household_id",
            "active_from",
            "active_until",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    member_id: Mapped[str] = mapped_column(String(36), nullable=False)
    household_id: Mapped[int] = mapped_column(nullable=False)
    active_from: Mapped[date] = mapped_column(Date, nullable=False)
    active_until: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarEvent(Base):
    __tablename__ = "calendar_events"
    __table_args__ = (
        UniqueConstraint("id", "household_id", name="uq_calendar_events_id_household"),
        ForeignKeyConstraint(
            ["created_by_member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["organizer_member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["series_parent_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="SET NULL",
        ),
        CheckConstraint("scope IN ('personal','family','selected')", name="calendar_event_scope"),
        CheckConstraint(
            "status IN ('confirmed','tentative','cancelled','deleted')",
            name="calendar_event_status",
        ),
        CheckConstraint("busy_mode IN ('busy','free','tentative')", name="calendar_event_busy"),
        CheckConstraint("version >= 1", name="calendar_event_version"),
        CheckConstraint("end_utc > start_utc", name="calendar_event_time_order"),
        CheckConstraint(
            "screen_mode IN ('hidden','title','safe_label')",
            name="calendar_event_screen_mode",
        ),
        Index("ix_calendar_events_household_range", "household_id", "start_utc", "end_utc"),
        Index("ix_calendar_events_household_status", "household_id", "status", "deleted_at"),
        Index("ix_calendar_events_source_uid", "household_id", "source_uid"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    household_id: Mapped[int] = mapped_column(nullable=False)
    created_by_member_id: Mapped[str] = mapped_column(String(36), nullable=False)
    organizer_member_id: Mapped[str] = mapped_column(String(36), nullable=False)
    scope: Mapped[str] = mapped_column(String(12), nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    private_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    place: Mapped[str | None] = mapped_column(String(500), nullable=True)
    directions_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    meeting_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    tags_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="confirmed")
    busy_mode: Mapped[str] = mapped_column(String(12), nullable=False, default="busy")
    all_day: Mapped[bool] = mapped_column(Boolean, nullable=False)
    start_local: Mapped[str] = mapped_column(String(32), nullable=False)
    end_local: Mapped[str] = mapped_column(String(32), nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    start_offset_choice: Mapped[str | None] = mapped_column(String(8), nullable=True)
    end_offset_choice: Mapped[str | None] = mapped_column(String(8), nullable=True)
    start_utc: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_utc: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    recurrence_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    reminder_rules_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    school_link_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    screen_mode: Mapped[str] = mapped_column(String(12), nullable=False, default="hidden")
    screen_safe_label: Mapped[str | None] = mapped_column(String(300), nullable=True)
    source_uid: Mapped[str | None] = mapped_column(String(255), nullable=True)
    series_parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    recoverable_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarEventGrant(Base):
    __tablename__ = "calendar_event_grants"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint("permission IN ('view','edit')", name="calendar_event_grant_permission"),
        Index("ix_calendar_event_grants_member", "household_id", "member_id", "event_id"),
    )

    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    member_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    household_id: Mapped[int] = mapped_column(primary_key=True)
    permission: Mapped[str] = mapped_column(String(8), nullable=False, default="view")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarEventParticipant(Base):
    __tablename__ = "calendar_event_participants"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "role IN ('required','optional','driver','follower')",
            name="calendar_participant_role",
        ),
        CheckConstraint(
            "response IN ('needs_action','going','maybe','declined')",
            name="calendar_participant_response",
        ),
        Index("ix_calendar_participants_member", "household_id", "member_id", "event_id"),
    )

    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    member_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    household_id: Mapped[int] = mapped_column(primary_key=True)
    role: Mapped[str] = mapped_column(String(12), nullable=False)
    response: Mapped[str] = mapped_column(String(16), nullable=False, default="needs_action")
    response_comment: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    proposed_time_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarEventOccurrenceResponse(Base):
    __tablename__ = "calendar_event_occurrence_responses"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "member_id", "household_id"],
            [
                "calendar_event_participants.event_id",
                "calendar_event_participants.member_id",
                "calendar_event_participants.household_id",
            ],
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "response IN ('needs_action','going','maybe','declined')",
            name="calendar_occurrence_response_value",
        ),
        Index(
            "ix_calendar_occurrence_responses_member",
            "household_id",
            "member_id",
            "original_occurrence_key",
        ),
    )

    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    member_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    household_id: Mapped[int] = mapped_column(primary_key=True)
    original_occurrence_key: Mapped[str] = mapped_column(String(128), primary_key=True)
    response: Mapped[str] = mapped_column(String(16), nullable=False)
    response_comment: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    proposed_time_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    responded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarEventGuest(Base):
    __tablename__ = "calendar_event_guests"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint("role IN ('required','optional')", name="calendar_guest_role"),
        CheckConstraint(
            "response IN ('needs_action','going','maybe','declined')",
            name="calendar_guest_response",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    household_id: Mapped[int] = mapped_column(nullable=False)
    display_name: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(12), nullable=False)
    response: Mapped[str] = mapped_column(String(16), nullable=False, default="needs_action")


class CalendarResource(Base):
    __tablename__ = "calendar_resources"
    __table_args__ = (
        UniqueConstraint("id", "household_id", name="uq_calendar_resources_id_household"),
        UniqueConstraint("household_id", "name", name="uq_calendar_resources_household_name"),
        CheckConstraint(
            "kind IN ('vehicle','room','equipment','other')",
            name="calendar_resource_kind",
        ),
        CheckConstraint("version >= 1", name="calendar_resource_version"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarEventResource(Base):
    __tablename__ = "calendar_event_resources"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["resource_id", "household_id"],
            ["calendar_resources.id", "calendar_resources.household_id"],
            ondelete="RESTRICT",
        ),
        Index("ix_calendar_event_resources_resource", "household_id", "resource_id"),
    )

    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    resource_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    household_id: Mapped[int] = mapped_column(primary_key=True)
    start_local: Mapped[str] = mapped_column(String(32), nullable=False)
    end_local: Mapped[str] = mapped_column(String(32), nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False)


class CalendarEventTransportLeg(Base):
    __tablename__ = "calendar_event_transport_legs"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["driver_member_id", "household_id"],
            ["calendar_members.id", "calendar_members.household_id"],
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "kind IN ('dropoff','pickup','round_trip','other')",
            name="calendar_transport_kind",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    household_id: Mapped[int] = mapped_column(nullable=False)
    driver_member_id: Mapped[str] = mapped_column(String(36), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    start_local: Mapped[str] = mapped_column(String(32), nullable=False)
    end_local: Mapped[str] = mapped_column(String(32), nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    offset_choice: Mapped[str | None] = mapped_column(String(8), nullable=True)
    resource_ids_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")


class CalendarEventSourceLink(Base):
    __tablename__ = "calendar_event_source_links"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("event_id", "kind", "source_id", name="uq_calendar_event_source_link"),
        CheckConstraint(
            "kind IN ('discovery_activity','recipe','chore_reservation','family_date')",
            name="calendar_source_link_kind",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    household_id: Mapped[int] = mapped_column(nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    source_id: Mapped[str] = mapped_column(String(255), nullable=False)
    safe_label: Mapped[str | None] = mapped_column(String(300), nullable=True)
    source_revision: Mapped[str | None] = mapped_column(String(255), nullable=True)


class CalendarRecurrenceException(Base):
    __tablename__ = "calendar_recurrence_exceptions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["override_event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="SET NULL",
        ),
        UniqueConstraint("event_id", "original_occurrence_key", name="uq_calendar_recurrence_key"),
        CheckConstraint("action IN ('cancel','override')", name="calendar_recurrence_action"),
        Index("ix_calendar_recurrence_destination", "household_id", "override_event_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    household_id: Mapped[int] = mapped_column(nullable=False)
    original_occurrence_key: Mapped[str] = mapped_column(String(128), nullable=False)
    action: Mapped[str] = mapped_column(String(12), nullable=False)
    override_event_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarSavedView(Base):
    __tablename__ = "calendar_saved_views"
    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_calendar_saved_view_user_name"),
        CheckConstraint("version >= 1", name="calendar_saved_view_version"),
        CheckConstraint("mode IN ('today','day','week','month','agenda')", name="calendar_saved_view_mode"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    mode: Mapped[str] = mapped_column(String(12), nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    week_start: Mapped[str] = mapped_column(String(2), nullable=False)
    time_format: Mapped[str] = mapped_column(String(3), nullable=False)
    filter_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)


class CalendarMutationReceipt(Base):
    __tablename__ = "calendar_mutation_receipts"
    __table_args__ = (
        UniqueConstraint(
            "household_id", "actor_user_id", "action", "operation_id",
            name="uq_calendar_mutation_operation",
        ),
        CheckConstraint("state IN ('pending','completed')", name="calendar_mutation_state"),
        Index("ix_calendar_mutation_created", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    household_id: Mapped[int] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), nullable=False
    )
    actor_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(200), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    state: Mapped[str] = mapped_column(String(12), nullable=False, default="pending")
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    response_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


CALENDAR_CORE_MODELS = (
    CalendarMember,
    CalendarMemberWindow,
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
    CalendarEventOccurrenceResponse,
    CalendarEventGuest,
    CalendarResource,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarEventSourceLink,
    CalendarRecurrenceException,
    CalendarSavedView,
    CalendarMutationReceipt,
)
