"""Fail-closed guards for model-backed Calendar migration table groups."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from alembic import command
from alembic.config import Config
import pytest
import sqlalchemy as sa
from sqlalchemy import text

from app.config import get_settings
from app.db import Base
from app.models import ALL_MODELS


_ = ALL_MODELS

GROUPS = {
    "20261218_0035": frozenset(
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
    ),
    "20261218_0036": frozenset(
        {
            "calendar_requests",
            "calendar_request_revisions",
            "calendar_request_operations",
        }
    ),
    "20261218_0040": frozenset(
        {"calendar_templates", "calendar_child_export_grants"}
    ),
}
PREDECESSORS = {
    "20261218_0035": "20261213_0034",
    "20261218_0036": "20261218_0035",
    "20261218_0040": "20261218_0039",
}


def _config() -> Config:
    backend = Path(__file__).resolve().parents[1]
    config = Config(str(backend / "alembic.ini"))
    config.set_main_option("script_location", str(backend / "alembic"))
    return config


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    url = f"sqlite:///{tmp_path / 'calendar-model-revision-guard.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("SECRET_KEY", "g" * 32)
    get_settings.cache_clear()
    yield url
    get_settings.cache_clear()


def _engine(database_url: str) -> sa.Engine:
    return sa.create_engine(database_url, future=True)


def _prepare(database_url: str, revision: str, *, current_schema: bool) -> None:
    command.upgrade(_config(), PREDECESSORS[revision])
    engine = _engine(database_url)
    if current_schema:
        Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE revision_guard_sentinel "
            "(id INTEGER PRIMARY KEY, value TEXT NOT NULL)"
        )
        connection.execute(
            text("INSERT INTO revision_guard_sentinel(id,value) VALUES (1,'keep')")
        )
    engine.dispose()


def _revision(database_url: str) -> str:
    engine = _engine(database_url)
    with engine.connect() as connection:
        value = connection.scalar(text("SELECT version_num FROM alembic_version"))
    engine.dispose()
    assert isinstance(value, str)
    return value


def _snapshot(database_url: str) -> tuple[
    list[tuple[str, str, str]],
    list[tuple[int, str]],
    list[tuple[str, int]],
]:
    engine = _engine(database_url)
    with engine.connect() as connection:
        schema = [
            tuple(row)
            for row in connection.execute(
                text(
                    "SELECT type,name,sql FROM sqlite_master "
                    "WHERE sql IS NOT NULL ORDER BY type,name"
                )
            )
        ]
        sentinel = [
            tuple(row)
            for row in connection.execute(
                text("SELECT id,value FROM revision_guard_sentinel ORDER BY id")
            )
        ]
        permissions = [
            tuple(row)
            for row in connection.execute(
                text(
                    "SELECT 'module',enabled FROM modules WHERE key='calendar' "
                    "UNION ALL "
                    "SELECT 'household:' || household_id,enabled "
                    "FROM household_module_access WHERE module_key='calendar' "
                    "ORDER BY 1"
                )
            )
        ]
    engine.dispose()
    return schema, sentinel, permissions


def _recreate_table(
    connection: sa.Connection,
    table_name: str,
    transform: Callable[[str], str],
) -> None:
    ddl = connection.scalar(
        text("SELECT sql FROM sqlite_master WHERE type='table' AND name=:name"),
        {"name": table_name},
    )
    assert isinstance(ddl, str)
    index_ddls = connection.scalars(
        text(
            "SELECT sql FROM sqlite_master WHERE type='index' "
            "AND tbl_name=:name AND sql IS NOT NULL ORDER BY name"
        ),
        {"name": table_name},
    ).all()
    malformed = transform(ddl)
    assert malformed != ddl
    connection.exec_driver_sql(f'DROP TABLE "{table_name}"')
    connection.exec_driver_sql(malformed)
    for index_ddl in index_ddls:
        connection.exec_driver_sql(index_ddl)


@pytest.mark.parametrize("revision", tuple(GROUPS))
def test_partial_preexisting_group_fails_without_any_mutation(
    database_url: str, revision: str
) -> None:
    _prepare(database_url, revision, current_schema=True)
    engine = _engine(database_url)
    dropped = sorted(GROUPS[revision])[-1]
    with engine.begin() as connection:
        connection.exec_driver_sql(f'DROP TABLE "{dropped}"')
    engine.dispose()
    before = _snapshot(database_url)

    with pytest.raises(RuntimeError, match="partial preexisting revision table group"):
        command.upgrade(_config(), revision)

    assert _revision(database_url) == PREDECESSORS[revision]
    assert _snapshot(database_url) == before


def _damage_0035(connection: sa.Connection) -> None:
    connection.exec_driver_sql("DROP INDEX ix_calendar_members_household_active")
    connection.exec_driver_sql(
        "CREATE INDEX ix_calendar_members_household_active "
        "ON calendar_members (household_id)"
    )


def _damage_0036(connection: sa.Connection) -> None:
    _recreate_table(
        connection,
        "calendar_request_operations",
        lambda ddl: ddl.replace(
            "completed_at IS NULL OR response_json IS NOT NULL",
            "completed_at IS NULL",
        ),
    )


def _damage_0040_template_index(connection: sa.Connection) -> None:
    connection.exec_driver_sql("DROP INDEX ix_calendar_templates_owner")
    connection.exec_driver_sql(
        "CREATE INDEX ix_calendar_templates_owner "
        "ON calendar_templates (household_id, owner_user_id)"
    )


@pytest.mark.parametrize(
    ("revision", "damage"),
    [
        ("20261218_0035", _damage_0035),
        ("20261218_0036", _damage_0036),
        ("20261218_0040", _damage_0040_template_index),
    ],
)
def test_malformed_full_group_fails_without_any_mutation(
    database_url: str,
    revision: str,
    damage: Callable[[sa.Connection], None],
) -> None:
    _prepare(database_url, revision, current_schema=True)
    engine = _engine(database_url)
    with engine.begin() as connection:
        damage(connection)
    engine.dispose()
    before = _snapshot(database_url)

    with pytest.raises(RuntimeError, match="malformed preexisting revision table"):
        command.upgrade(_config(), revision)

    assert _revision(database_url) == PREDECESSORS[revision]
    assert _snapshot(database_url) == before


@pytest.mark.parametrize(
    ("table_name", "old", "new"),
    [
        (
            "calendar_templates",
            "all_day IN (0, 1) AND ((all_day = 1 AND duration_minutes IS NULL) OR (all_day = 0 AND duration_minutes IS NOT NULL AND duration_minutes BETWEEN 1 AND 10080))",
            "all_day IN (0, 1)",
        ),
        (
            "calendar_child_export_grants",
            "granting_parent_household_id = household_id",
            "granting_parent_household_id IS NOT NULL",
        ),
        (
            "calendar_child_export_grants",
            "enabled IN (0, 1) AND (enabled = 0 OR (granting_parent_user_id IS NOT NULL AND granting_parent_household_id IS NOT NULL))",
            "enabled IN (0, 1)",
        ),
    ],
    ids=["nullable-duration", "mixed-parent-household", "enabled-parent-shape"],
)
def test_0040_rejects_weakened_boolean_duration_and_parent_constraints(
    database_url: str, table_name: str, old: str, new: str
) -> None:
    revision = "20261218_0040"
    _prepare(database_url, revision, current_schema=True)
    engine = _engine(database_url)
    with engine.begin() as connection:
        _recreate_table(connection, table_name, lambda ddl: ddl.replace(old, new))
    engine.dispose()
    before = _snapshot(database_url)

    with pytest.raises(RuntimeError, match="malformed preexisting revision table"):
        command.upgrade(_config(), revision)

    assert _revision(database_url) == PREDECESSORS[revision]
    assert _snapshot(database_url) == before


def test_0040_exact_single_invalid_table_reproduction_fails_closed(
    database_url: str,
) -> None:
    revision = "20261218_0040"
    _prepare(database_url, revision, current_schema=False)
    engine = _engine(database_url)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE calendar_templates "
            "(invalid_test_column TEXT PRIMARY KEY)"
        )
    engine.dispose()
    before = _snapshot(database_url)

    with pytest.raises(RuntimeError, match="partial preexisting revision table group"):
        command.upgrade(_config(), revision)

    assert _revision(database_url) == PREDECESSORS[revision]
    assert _snapshot(database_url) == before


def test_full_precreated_current_schema_is_accepted_retained_and_reupgrade_safe(
    database_url: str,
) -> None:
    command.upgrade(_config(), "20261213_0034")
    engine = _engine(database_url)
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE revision_guard_sentinel "
            "(id INTEGER PRIMARY KEY, value TEXT NOT NULL)"
        )
        connection.exec_driver_sql(
            "INSERT INTO revision_guard_sentinel(id,value) VALUES (1,'keep')"
        )
    engine.dispose()
    before = _snapshot(database_url)

    command.upgrade(_config(), "20261218_0040")
    after_upgrade = _snapshot(database_url)
    assert _revision(database_url) == "20261218_0040"
    assert after_upgrade[1] == before[1]
    before_schema = {(kind, name): ddl for kind, name, ddl in before[0]}
    after_schema = {(kind, name): ddl for kind, name, ddl in after_upgrade[0]}
    for key, ddl in before_schema.items():
        assert after_schema[key] == ddl

    command.downgrade(_config(), "20261218_0039")
    command.upgrade(_config(), "20261218_0040")
    assert _revision(database_url) == "20261218_0040"
    assert _snapshot(database_url) == after_upgrade
