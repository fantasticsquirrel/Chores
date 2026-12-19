"""Add durable owner-bound iCalendar import previews."""

from alembic import op
import sqlalchemy as sa

from app.migration_preexisting_schema import create_or_validate_sqlite_group


revision = "20261218_0039"
down_revision = "20261218_0038"
branch_labels = None
depends_on = None


TABLE_NAMES = frozenset({"calendar_ics_import_previews"})


def _create_tables(op) -> None:
    op.create_table(
        "calendar_ics_import_previews",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "household_id",
            sa.Integer,
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "owner_user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("operation_id", sa.String(200), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("preview_json", sa.Text, nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("committed_at", sa.DateTime(timezone=True)),
        sa.Column("commit_operation_id", sa.String(200)),
        sa.Column("commit_request_hash", sa.String(64)),
        sa.Column("commit_result_json", sa.Text),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "household_id",
            "owner_user_id",
            "operation_id",
            name="uq_calendar_ics_preview_operation",
        ),
    )
    op.create_index(
        "ix_calendar_ics_preview_owner_expiry",
        "calendar_ics_import_previews",
        ["household_id", "owner_user_id", "expires_at"],
    )
    op.create_index(
        "ix_calendar_ics_import_previews_household_id",
        "calendar_ics_import_previews",
        ["household_id"],
    )
    op.create_index(
        "ix_calendar_ics_import_previews_owner_user_id",
        "calendar_ics_import_previews",
        ["owner_user_id"],
    )
    op.create_index(
        "ix_calendar_ics_import_previews_expires_at",
        "calendar_ics_import_previews",
        ["expires_at"],
    )


def upgrade() -> None:
    create_or_validate_sqlite_group(op, TABLE_NAMES, _create_tables)


def downgrade() -> None:
    op.drop_table("calendar_ics_import_previews")
