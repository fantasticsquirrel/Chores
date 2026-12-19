"""Add durable daily Calendar conflict scan progress and witnesses.

The revision is additive and creates no state rows. Downgrade intentionally
retains both tables and their deduplication history so a code rollback cannot
re-notify already witnessed conflict pairs.
"""

from alembic import op
import sqlalchemy as sa

from app.migration_preexisting_schema import create_or_validate_sqlite_group


revision = "20261219_0041"
down_revision = "20261218_0040"
branch_labels = None
depends_on = None


TABLE_NAMES = frozenset(
    {"calendar_conflict_scan_state", "calendar_conflict_witnesses"}
)


def _create_tables(operations) -> None:
    operations.create_table(
        "calendar_conflict_scan_state",
        sa.Column(
            "household_id",
            sa.Integer,
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("scan_local_date", sa.Date, nullable=False),
        sa.Column("timezone", sa.String(64), nullable=False),
        sa.Column("timezone_version", sa.String(64), nullable=False),
        sa.Column("cursor", sa.String(255)),
        sa.Column("failure_count", sa.Integer, nullable=False),
        sa.Column("retry_at", sa.DateTime(timezone=True)),
        sa.Column("last_failure_at", sa.DateTime(timezone=True)),
        sa.Column("last_error_code", sa.String(64), nullable=False),
        sa.Column("last_completed_at", sa.DateTime(timezone=True)),
        sa.Column("next_due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "failure_count >= 0",
            name="calendar_conflict_scan_failure_count_nonnegative",
        ),
    )
    operations.create_index(
        "ix_calendar_conflict_scan_due",
        "calendar_conflict_scan_state",
        ["next_due_at", "last_completed_at", "household_id"],
    )

    operations.create_table(
        "calendar_conflict_witnesses",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "household_id",
            sa.Integer,
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Integer, nullable=False),
        sa.Column("left_event_id", sa.String(36), nullable=False),
        sa.Column("left_occurrence_key", sa.String(128), nullable=False),
        sa.Column("right_event_id", sa.String(36), nullable=False),
        sa.Column("right_occurrence_key", sa.String(128), nullable=False),
        sa.Column("disposition", sa.String(16), nullable=False),
        sa.Column(
            "notification_id",
            sa.Integer,
            sa.ForeignKey("notifications.id", ondelete="SET NULL"),
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["users.id", "users.household_id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["left_event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["right_event_id", "household_id"],
            ["calendar_events.id", "calendar_events.household_id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "household_id",
            "user_id",
            "left_event_id",
            "left_occurrence_key",
            "right_event_id",
            "right_occurrence_key",
            name="uq_calendar_conflict_witness_pair",
        ),
        sa.CheckConstraint(
            "disposition IN ('acknowledged','notified')",
            name="calendar_conflict_witness_disposition",
        ),
        sa.CheckConstraint(
            "left_event_id < right_event_id OR "
            "(left_event_id = right_event_id AND "
            "left_occurrence_key < right_occurrence_key)",
            name="calendar_conflict_witness_canonical_order",
        ),
    )
    operations.create_index(
        "ix_calendar_conflict_witness_expiry",
        "calendar_conflict_witnesses",
        ["expires_at", "household_id"],
    )
    operations.create_index(
        "ix_calendar_conflict_witnesses_notification_id",
        "calendar_conflict_witnesses",
        ["notification_id"],
    )


def upgrade() -> None:
    create_or_validate_sqlite_group(op, TABLE_NAMES, _create_tables)


def downgrade() -> None:
    pass
