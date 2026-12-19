"""Add scoped Calendar display pairing and device grants."""

from alembic import op
import sqlalchemy as sa

from app.migration_preexisting_schema import create_or_validate_sqlite_group


revision = "20261218_0038"
down_revision = "20261218_0037"
branch_labels = None
depends_on = None


TABLE_NAMES = frozenset(
    {
        "calendar_displays",
        "calendar_display_pairings",
        "calendar_display_operations",
        "calendar_display_rate_attempts",
    }
)


def _create_tables(op) -> None:
    op.create_table(
        "calendar_displays",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "household_id",
            sa.Integer,
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "approved_by_user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("policy_version", sa.Integer, nullable=False),
        sa.Column("policy_json", sa.Text, nullable=False),
        sa.Column("feed_item_salt", sa.String(64), nullable=False),
        sa.Column("credential_hash", sa.String(64)),
        sa.Column("previous_credential_hash", sa.String(64)),
        sa.Column("previous_credential_expires_at", sa.DateTime(timezone=True)),
        sa.Column("credential_expires_at", sa.DateTime(timezone=True)),
        sa.Column("last_contact_at", sa.DateTime(timezone=True)),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("version > 0", name="calendar_display_version_positive"),
        sa.CheckConstraint(
            "policy_version > 0", name="calendar_display_policy_version_positive"
        ),
        sa.CheckConstraint(
            "status IN ('active','revoked')", name="calendar_display_status"
        ),
    )
    op.create_index(
        "ix_calendar_display_household_status",
        "calendar_displays",
        ["household_id", "status"],
    )
    for column in (
        "household_id",
        "approved_by_user_id",
        "credential_expires_at",
        "last_contact_at",
        "revoked_at",
    ):
        op.create_index(
            f"ix_calendar_displays_{column}", "calendar_displays", [column]
        )

    op.create_table(
        "calendar_display_pairings",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_code_hash", sa.String(64), nullable=False),
        sa.Column("challenge_hash", sa.String(64), nullable=False),
        sa.Column("device_name", sa.String(80), nullable=False),
        sa.Column("capabilities_json", sa.Text, nullable=False),
        sa.Column("preview_policy_hash", sa.String(64)),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True)),
        sa.Column(
            "approved_by_user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="SET NULL"),
        ),
        sa.Column(
            "household_id",
            sa.Integer,
            sa.ForeignKey("households.id", ondelete="CASCADE"),
        ),
        sa.Column(
            "display_id",
            sa.String(36),
            sa.ForeignKey("calendar_displays.id", ondelete="CASCADE"),
            unique=True,
        ),
        sa.Column("exchange_token_hash", sa.String(64)),
        sa.Column("exchange_expires_at", sa.DateTime(timezone=True)),
        sa.Column("exchange_consumed_at", sa.DateTime(timezone=True)),
        sa.Column("last_poll_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "status IN ('pending','approved','exchanged','expired')",
            name="calendar_display_pairing_status",
        ),
    )
    op.create_index(
        "ix_calendar_display_pairing_status_expiry",
        "calendar_display_pairings",
        ["status", "expires_at"],
    )
    op.create_index(
        "ix_calendar_display_pairings_user_code_hash",
        "calendar_display_pairings",
        ["user_code_hash"],
        unique=True,
    )
    for column in (
        "expires_at",
        "approved_by_user_id",
        "household_id",
    ):
        op.create_index(
            f"ix_calendar_display_pairings_{column}",
            "calendar_display_pairings",
            [column],
        )

    op.create_table(
        "calendar_display_operations",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("action", sa.String(40), nullable=False),
        sa.Column("operation_id", sa.String(128), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("response_json", sa.Text, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "user_id",
            "action",
            "operation_id",
            name="uq_calendar_display_operation",
        ),
    )
    op.create_index(
        "ix_calendar_display_operations_user_id",
        "calendar_display_operations",
        ["user_id"],
    )

    op.create_table(
        "calendar_display_rate_attempts",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("bucket", sa.String(24), nullable=False),
        sa.Column("key_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "bucket IN ('pair_start','code_lookup','pair_poll','device_feed')",
            name="calendar_display_rate_bucket",
        ),
    )
    op.create_index(
        "ix_calendar_display_rate_window",
        "calendar_display_rate_attempts",
        ["bucket", "key_hash", "created_at"],
    )
    op.create_index(
        "ix_calendar_display_rate_created_at",
        "calendar_display_rate_attempts",
        ["created_at"],
    )


def upgrade() -> None:
    create_or_validate_sqlite_group(op, TABLE_NAMES, _create_tables)


def downgrade() -> None:
    op.drop_table("calendar_display_rate_attempts")
    op.drop_table("calendar_display_operations")
    op.drop_table("calendar_display_pairings")
    op.drop_table("calendar_displays")
