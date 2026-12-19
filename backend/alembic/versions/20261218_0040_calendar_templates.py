"""Personal Calendar templates and child export permissions.

Both records are additive. Downgrade preserves personal templates and grant
history while disabling every child export permission, so household data is
never deleted by a code rollback. A later upgrade is safe because creation is
explicit and idempotent.
"""

from alembic import op
import sqlalchemy as sa

from app.migration_preexisting_schema import create_or_validate_sqlite_group


revision = "20261218_0040"
down_revision = "20261218_0039"
branch_labels = None
depends_on = None


TABLE_NAMES = frozenset(
    {"calendar_templates", "calendar_child_export_grants"}
)


def _create_tables(operations) -> None:
    from app.models.calendar_export_consent import CalendarChildExportGrant
    from app.models.calendar_templates import CalendarTemplate

    bind = operations.get_bind()
    for model in (CalendarTemplate, CalendarChildExportGrant):
        model.__table__.create(bind=bind)


def upgrade() -> None:
    create_or_validate_sqlite_group(op, TABLE_NAMES, _create_tables)


def downgrade() -> None:
    bind = op.get_bind()
    if sa.inspect(bind).has_table("calendar_child_export_grants"):
        bind.execute(
            sa.text(
                "UPDATE calendar_child_export_grants "
                "SET enabled=0, version=version+1, updated_at=CURRENT_TIMESTAMP "
                "WHERE enabled=1"
            )
        )
