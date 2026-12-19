"""Calendar core events, members, grants, recurrence and safe writes.

Calendar is globally catalogued but explicitly disabled for every existing
household. Missing household rows continue to deny access. Downgrade disables
the module and preserves calendar data for recovery.
"""

from alembic import op
import sqlalchemy as sa

from app.migration_preexisting_schema import create_or_validate_sqlite_group


revision = "20261218_0035"
down_revision = "20261213_0034"
branch_labels = None
depends_on = None


TABLE_NAMES = frozenset(
    {
        "calendar_members",
        "calendar_member_windows",
        "calendar_events",
        "calendar_event_grants",
        "calendar_event_participants",
        "calendar_event_occurrence_responses",
        "calendar_event_guests",
        "calendar_resources",
        "calendar_event_resources",
        "calendar_event_transport_legs",
        "calendar_event_source_links",
        "calendar_recurrence_exceptions",
        "calendar_saved_views",
        "calendar_mutation_receipts",
    }
)


def _create_tables(operations) -> None:
    from app.models.calendar import CALENDAR_CORE_MODELS

    bind = operations.get_bind()
    for model in CALENDAR_CORE_MODELS:
        model.__table__.create(bind=bind)


def upgrade() -> None:
    bind = op.get_bind()
    # This immutable revision creates only its explicit core table allowlist.
    # Never walk shared metadata: later Calendar revisions register their own
    # tables in the same process and must remain owned by those revisions.
    create_or_validate_sqlite_group(op, TABLE_NAMES, _create_tables)

    bind.execute(
        sa.text(
            "INSERT INTO modules (key,name,description,enabled) "
            "VALUES ('calendar','Calendar','Shared family schedules, personal plans, requests, reminders, and displays.',1) "
            "ON CONFLICT(key) DO UPDATE SET name=excluded.name, description=excluded.description"
        )
    )
    bind.execute(
        sa.text(
            "INSERT INTO household_module_access (household_id,module_key,enabled,created_at) "
            "SELECT id,'calendar',0,CURRENT_TIMESTAMP FROM households "
            "WHERE NOT EXISTS (SELECT 1 FROM household_module_access hma "
            "WHERE hma.household_id=households.id AND hma.module_key='calendar')"
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("UPDATE household_module_access SET enabled=0 WHERE module_key='calendar'"))
    bind.execute(sa.text("UPDATE modules SET enabled=0 WHERE key='calendar'"))
