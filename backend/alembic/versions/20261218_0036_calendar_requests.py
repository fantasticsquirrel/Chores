"""Add versioned Calendar child proposals and idempotent decisions."""

from alembic import op
import sqlalchemy as sa

from app.migration_preexisting_schema import create_or_validate_sqlite_group


revision = "20261218_0036"
down_revision = "20261218_0035"
branch_labels = None
depends_on = None


TABLE_NAMES = frozenset(
    {
        "calendar_requests",
        "calendar_request_revisions",
        "calendar_request_operations",
    }
)


def _create_tables(operations) -> None:
    from app.models.calendar_requests import (
        CalendarRequest,
        CalendarRequestOperation,
        CalendarRequestRevision,
    )

    bind = operations.get_bind()
    for table in (
        CalendarRequest.__table__,
        CalendarRequestRevision.__table__,
        CalendarRequestOperation.__table__,
    ):
        table.create(bind=bind)


def upgrade() -> None:
    create_or_validate_sqlite_group(op, TABLE_NAMES, _create_tables)


def downgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())
    for name in (
        "calendar_request_operations",
        "calendar_request_revisions",
        "calendar_requests",
    ):
        if name in existing:
            op.drop_table(name)
