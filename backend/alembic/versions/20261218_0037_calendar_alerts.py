"""Add Calendar alert preferences, triggers, links, and operation receipts."""

from alembic import op
import sqlalchemy as sa

from app.migration_preexisting_schema import create_or_validate_sqlite_group

revision = "20261218_0037"
down_revision = "20261218_0036"
branch_labels = None
depends_on = None


TABLE_NAMES = frozenset(
    {
        "calendar_reminder_preferences",
        "calendar_reminder_mutes",
        "calendar_reminder_triggers",
        "calendar_notification_links",
        "calendar_alert_operations",
        "calendar_alert_refresh_state",
    }
)


def _create_tables(op) -> None:
    op.create_table(
        "calendar_reminder_preferences",
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("household_id", sa.Integer, sa.ForeignKey("households.id", ondelete="CASCADE"), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("default_timed_rules_json", sa.Text, nullable=False),
        sa.Column("default_all_day_rules_json", sa.Text, nullable=False),
        sa.Column("categories_json", sa.Text, nullable=False),
        sa.Column("invitations", sa.Boolean, nullable=False), sa.Column("upcoming", sa.Boolean, nullable=False),
        sa.Column("request_decisions", sa.Boolean, nullable=False), sa.Column("changes", sa.Boolean, nullable=False),
        sa.Column("cancellations", sa.Boolean, nullable=False), sa.Column("conflict_alerts", sa.Boolean, nullable=False),
        sa.Column("morning_digest", sa.Boolean, nullable=False), sa.Column("weekly_digest", sa.Boolean, nullable=False),
        sa.Column("quiet_enabled", sa.Boolean, nullable=False), sa.Column("quiet_start", sa.String(5), nullable=False),
        sa.Column("quiet_end", sa.String(5), nullable=False), sa.Column("quiet_timezone", sa.String(64), nullable=False),
        sa.Column("browser_push_state", sa.String(24), nullable=False), sa.Column("native_push_state", sa.String(24), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False), sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("version > 0", name="calendar_reminder_preference_version_positive"),
        sa.CheckConstraint("browser_push_state IN ('enabled','disabled','permission_denied','unavailable')", name="calendar_browser_push_state"),
        sa.CheckConstraint("native_push_state IN ('enabled','disabled','permission_denied','unavailable')", name="calendar_native_push_state"),
    )
    op.create_index("ix_calendar_reminder_preferences_household_id", "calendar_reminder_preferences", ["household_id"])
    op.create_table(
        "calendar_reminder_mutes",
        sa.Column("id", sa.String(36), primary_key=True), sa.Column("household_id", sa.Integer, sa.ForeignKey("households.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False), sa.Column("event_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False), sa.UniqueConstraint("user_id", "event_id", name="uq_calendar_reminder_mute_user_event"),
    )
    op.create_index("ix_calendar_reminder_mutes_household_id", "calendar_reminder_mutes", ["household_id"])
    op.create_index("ix_calendar_reminder_mutes_user_id", "calendar_reminder_mutes", ["user_id"])
    op.create_index("ix_calendar_reminder_mutes_event_id", "calendar_reminder_mutes", ["event_id"])
    op.create_table(
        "calendar_reminder_triggers",
        sa.Column("id", sa.String(36), primary_key=True), sa.Column("household_id", sa.Integer, sa.ForeignKey("households.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("event_id", sa.String(36)), sa.Column("request_id", sa.String(36)), sa.Column("original_occurrence_key", sa.String(128)),
        sa.Column("kind", sa.String(32), nullable=False), sa.Column("channels_json", sa.Text, nullable=False), sa.Column("logical_key", sa.String(255), nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False), sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("event_version", sa.Integer), sa.Column("rule_revision", sa.Integer, nullable=False), sa.Column("state", sa.String(24), nullable=False),
        sa.Column("snoozed_until", sa.DateTime(timezone=True)), sa.Column("dismissed_at", sa.DateTime(timezone=True)), sa.Column("lease_expires_at", sa.DateTime(timezone=True)),
        sa.Column("invalidated_at", sa.DateTime(timezone=True)), sa.Column("invalidation_reason", sa.String(64), nullable=False),
        sa.Column("notification_id", sa.Integer, sa.ForeignKey("notifications.id", ondelete="SET NULL")), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("logical_key", name="uq_calendar_reminder_trigger_logical_key"),
        sa.CheckConstraint("state IN ('scheduled','processing','queued','dismissed','invalidated','expired')", name="calendar_reminder_trigger_state"),
    )
    op.create_index("ix_calendar_reminder_due", "calendar_reminder_triggers", ["state", "due_at", "lease_expires_at"])
    op.create_index("ix_calendar_reminder_event_user", "calendar_reminder_triggers", ["household_id", "event_id", "user_id"])
    for column in ("household_id", "user_id", "event_id", "request_id", "due_at", "expires_at", "state", "notification_id"):
        op.create_index(f"ix_calendar_reminder_triggers_{column}", "calendar_reminder_triggers", [column])
    op.create_table(
        "calendar_notification_links",
        sa.Column("notification_id", sa.Integer, sa.ForeignKey("notifications.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("household_id", sa.Integer, sa.ForeignKey("households.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False), sa.Column("target_kind", sa.String(32), nullable=False),
        sa.Column("event_id", sa.String(36)), sa.Column("request_id", sa.String(36)), sa.Column("original_occurrence_key", sa.String(128)),
        sa.Column("invalidated_at", sa.DateTime(timezone=True)), sa.Column("invalidation_reason", sa.String(64), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("target_kind IN ('calendar_event','calendar_request','calendar_home','generic_removal')", name="calendar_notification_target_kind"),
    )
    op.create_index("ix_calendar_notification_target", "calendar_notification_links", ["household_id", "target_kind", "event_id", "request_id"])
    for column in ("household_id", "user_id", "invalidated_at"):
        op.create_index(f"ix_calendar_notification_links_{column}", "calendar_notification_links", [column])
    op.create_table(
        "calendar_alert_operations",
        sa.Column("id", sa.Integer, primary_key=True), sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("action", sa.String(40), nullable=False), sa.Column("operation_id", sa.String(128), nullable=False), sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("response_json", sa.Text, nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "action", "operation_id", name="uq_calendar_alert_operation"),
    )
    op.create_index("ix_calendar_alert_operations_user_id", "calendar_alert_operations", ["user_id"])
    op.create_table(
        "calendar_alert_refresh_state",
        sa.Column("stream", sa.String(32), primary_key=True),
        sa.Column("cursor", sa.String(128)),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "stream IN ('events','digest_users')",
            name="calendar_alert_refresh_stream",
        ),
    )


def upgrade() -> None:
    create_or_validate_sqlite_group(op, TABLE_NAMES, _create_tables)


def downgrade() -> None:
    op.drop_table("calendar_alert_refresh_state")
    op.drop_table("calendar_alert_operations")
    op.drop_table("calendar_notification_links")
    op.drop_table("calendar_reminder_triggers")
    op.drop_table("calendar_reminder_mutes")
    op.drop_table("calendar_reminder_preferences")
