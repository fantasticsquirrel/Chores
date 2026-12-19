from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from app.models import (
    CalendarChildExportGrant,
    CalendarMember,
    CalendarTemplate,
    Child,
    Household,
    User,
)


NOW = datetime(2026, 12, 19, tzinfo=UTC)


@pytest.fixture
def schema_engine(tmp_path) -> Engine:
    engine = create_engine(f"sqlite:///{tmp_path / 'calendar-invariants.sqlite'}")

    @event.listens_for(engine, "connect")
    def _enable_foreign_keys(dbapi_connection, _connection_record) -> None:
        dbapi_connection.execute("PRAGMA foreign_keys=ON")

    for table in (
        Household.__table__,
        Child.__table__,
        User.__table__,
        CalendarMember.__table__,
        CalendarTemplate.__table__,
        CalendarChildExportGrant.__table__,
    ):
        table.create(engine)
    with engine.begin() as connection:
        for household_id, owner_id in ((1, 10), (2, 20)):
            connection.execute(
                text(
                    "INSERT INTO households "
                    "(id, name, timezone, owner_user_id, created_at) "
                    "VALUES (:id, :name, 'UTC', :owner_id, :now)"
                ),
                {
                    "id": household_id,
                    "name": f"Household {household_id}",
                    "owner_id": owner_id,
                    "now": NOW,
                },
            )
            connection.execute(
                text(
                    "INSERT INTO users "
                    "(id, household_id, email, password_hash, role, active, "
                    "session_generation, created_at) "
                    "VALUES (:id, :household_id, :email, 'unused', "
                    "'PARENT_ADMIN', 1, 0, :now)"
                ),
                {
                    "id": owner_id,
                    "household_id": household_id,
                    "email": f"owner-{household_id}@example.test",
                    "now": NOW,
                },
            )
        connection.execute(
            text(
                "INSERT INTO users "
                "(id, household_id, email, password_hash, role, active, "
                "session_generation, created_at) "
                "VALUES (11, 1, 'parent@example.test', 'unused', 'PARENT', "
                "1, 0, :now)"
            ),
            {"now": NOW},
        )
        for child_id in range(1, 16):
            connection.execute(
                text(
                    "INSERT INTO children "
                    "(id, household_id, name, active, created_at) "
                    "VALUES (:id, 1, :name, 1, :now)"
                ),
                {"id": child_id, "name": f"Child {child_id}", "now": NOW},
            )
            connection.execute(
                text(
                    "INSERT INTO calendar_members "
                    "(id, household_id, kind, child_id, display_name, accent, "
                    "active_from, created_at, updated_at) "
                    "VALUES (:id, 1, 'child', :child_id, :name, '#6d5bd0', "
                    "'2026-12-19', :now, :now)"
                ),
                {
                    "id": f"member-{child_id}",
                    "child_id": child_id,
                    "name": f"Child {child_id}",
                    "now": NOW,
                },
            )
    yield engine
    engine.dispose()


def _insert_grant(
    engine: Engine,
    *,
    member_number: int,
    enabled: int,
    parent_id: int | None,
    parent_household_id: int | None,
) -> None:
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO calendar_child_export_grants "
                "(household_id, member_id, membership_active_from, "
                "granting_parent_user_id, granting_parent_household_id, "
                "enabled, version, created_at, updated_at) "
                "VALUES (1, :member_id, '2026-12-19', :parent_id, "
                ":parent_household_id, :enabled, 1, :now, :now)"
            ),
            {
                "member_id": f"member-{member_number}",
                "parent_id": parent_id,
                "parent_household_id": parent_household_id,
                "enabled": enabled,
                "now": NOW,
            },
        )


@pytest.mark.parametrize(
    ("member_number", "enabled", "parent_id", "parent_household_id"),
    [
        (1, 1, 999_991, None),
        (2, 0, 11, None),
        (3, 0, None, 1),
        (4, 1, 11, 2),
        (5, 1, None, None),
        (6, -1, None, None),
        (7, 2, 11, 1),
    ],
)
def test_export_grant_rejects_invalid_parent_and_boolean_shapes(
    schema_engine: Engine,
    member_number: int,
    enabled: int,
    parent_id: int | None,
    parent_household_id: int | None,
) -> None:
    with pytest.raises(IntegrityError):
        _insert_grant(
            schema_engine,
            member_number=member_number,
            enabled=enabled,
            parent_id=parent_id,
            parent_household_id=parent_household_id,
        )


def test_export_grant_accepts_valid_shapes_and_parent_delete_cascades(
    schema_engine: Engine,
) -> None:
    _insert_grant(
        schema_engine,
        member_number=8,
        enabled=0,
        parent_id=None,
        parent_household_id=None,
    )
    _insert_grant(
        schema_engine,
        member_number=9,
        enabled=1,
        parent_id=11,
        parent_household_id=1,
    )

    with schema_engine.begin() as connection:
        assert connection.scalar(
            text("SELECT count(*) FROM calendar_child_export_grants")
        ) == 2
        connection.execute(text("DELETE FROM users WHERE id = 11"))
        assert connection.scalar(
            text("SELECT count(*) FROM calendar_child_export_grants")
        ) == 1
        assert connection.scalar(
            text(
                "SELECT enabled FROM calendar_child_export_grants "
                "WHERE member_id = 'member-8'"
            )
        ) == 0


def _insert_template(
    engine: Engine,
    *,
    template_id: str,
    all_day: int,
    duration_minutes: int | None,
) -> None:
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO calendar_templates "
                "(id, household_id, owner_user_id, version, name, name_key, "
                "title, tags_json, all_day, duration_minutes, created_at, updated_at) "
                "VALUES (:id, 1, 10, 1, :id, :id, :id, '[]', :all_day, "
                ":duration_minutes, :now, :now)"
            ),
            {
                "id": template_id,
                "all_day": all_day,
                "duration_minutes": duration_minutes,
                "now": NOW,
            },
        )


@pytest.mark.parametrize(
    ("template_id", "all_day", "duration_minutes"),
    [
        ("timed-null", 0, None),
        ("timed-zero", 0, 0),
        ("timed-too-long", 0, 10_081),
        ("all-day-duration", 1, 60),
        ("boolean-negative", -1, None),
        ("boolean-two", 2, None),
    ],
)
def test_template_rejects_invalid_duration_and_boolean_shapes(
    schema_engine: Engine,
    template_id: str,
    all_day: int,
    duration_minutes: int | None,
) -> None:
    with pytest.raises(IntegrityError):
        _insert_template(
            schema_engine,
            template_id=template_id,
            all_day=all_day,
            duration_minutes=duration_minutes,
        )


def test_template_accepts_all_day_and_timed_duration_boundaries(
    schema_engine: Engine,
) -> None:
    _insert_template(
        schema_engine,
        template_id="all-day-valid",
        all_day=1,
        duration_minutes=None,
    )
    _insert_template(
        schema_engine,
        template_id="timed-minimum",
        all_day=0,
        duration_minutes=1,
    )
    _insert_template(
        schema_engine,
        template_id="timed-maximum",
        all_day=0,
        duration_minutes=10_080,
    )

    with schema_engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM calendar_templates")) == 3
