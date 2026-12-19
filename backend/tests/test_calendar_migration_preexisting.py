"""Regression coverage for Calendar tables created before revisions 0037-0039."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from alembic import command
from alembic.config import Config
import pytest
import sqlalchemy as sa
from sqlalchemy import text

from app.config import get_settings
from app.db import Base, get_engine
from app.models import ALL_MODELS


_ = ALL_MODELS
REVISION_0036 = "20261218_0036"
HEAD = "20261219_0041"
PREEXISTING_TABLES = frozenset(
    {
        "calendar_reminder_preferences",
        "calendar_reminder_mutes",
        "calendar_reminder_triggers",
        "calendar_notification_links",
        "calendar_alert_operations",
        "calendar_alert_refresh_state",
        "calendar_displays",
        "calendar_display_pairings",
        "calendar_display_operations",
        "calendar_display_rate_attempts",
        "calendar_ics_import_previews",
    }
)


def _config() -> Config:
    backend = Path(__file__).resolve().parents[1]
    config = Config(str(backend / "alembic.ini"))
    config.set_main_option("script_location", str(backend / "alembic"))
    return config


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    url = f"sqlite:///{tmp_path / 'calendar-preexisting.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("SECRET_KEY", "t" * 32)
    get_settings.cache_clear()
    yield url
    get_settings.cache_clear()


def _prepare_0036(database_url: str, *, create_current_schema: bool = True) -> None:
    command.upgrade(_config(), REVISION_0036)
    engine = get_engine(database_url)
    if create_current_schema:
        Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO modules(key,name,description,enabled) "
                "VALUES ('preexisting-sentinel','Sentinel','Must remain unchanged.',0)"
            )
        )


def _revision(database_url: str) -> str:
    with get_engine(database_url).connect() as connection:
        return connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()


def _sentinel(database_url: str) -> tuple[str, str, str, int]:
    with get_engine(database_url).connect() as connection:
        return connection.execute(
            text(
                "SELECT key,name,description,enabled FROM modules "
                "WHERE key='preexisting-sentinel'"
            )
        ).one()


def _schema_sql(database_url: str) -> dict[tuple[str, str], str]:
    with get_engine(database_url).connect() as connection:
        rows = connection.execute(
            text(
                "SELECT type,name,sql FROM sqlite_master "
                "WHERE sql IS NOT NULL AND "
                "((type='table' AND name LIKE 'calendar_%') OR "
                " (type='index' AND tbl_name LIKE 'calendar_%')) "
                "ORDER BY type,name"
            )
        )
        return {(row.type, row.name): row.sql for row in rows}


def test_valid_full_create_all_schema_is_strictly_accepted_and_retained(
    database_url: str,
) -> None:
    _prepare_0036(database_url)
    engine = get_engine(database_url)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO calendar_alert_refresh_state(stream,cursor,updated_at) "
                "VALUES ('events','keep-cursor',CURRENT_TIMESTAMP)"
            )
        )
    before = _schema_sql(database_url)

    command.upgrade(_config(), "head")

    after = _schema_sql(database_url)
    assert _revision(database_url) == HEAD
    assert _sentinel(database_url) == (
        "preexisting-sentinel",
        "Sentinel",
        "Must remain unchanged.",
        0,
    )
    assert {name for kind, name in before if kind == "table"} >= PREEXISTING_TABLES
    for key, ddl in before.items():
        assert after[key] == ddl, key
    with engine.connect() as connection:
        assert connection.execute(
            text("SELECT stream,cursor FROM calendar_alert_refresh_state")
        ).all() == [("events", "keep-cursor")]


def _wrong_index(connection: sa.Connection) -> None:
    connection.exec_driver_sql("DROP INDEX ix_calendar_reminder_preferences_household_id")
    connection.exec_driver_sql(
        "CREATE INDEX ix_calendar_reminder_preferences_household_id "
        "ON calendar_reminder_preferences (version)"
    )


def _wrong_constraint(connection: sa.Connection) -> None:
    connection.exec_driver_sql("DROP TABLE calendar_alert_refresh_state")
    connection.exec_driver_sql(
        "CREATE TABLE calendar_alert_refresh_state ("
        "stream VARCHAR(32) NOT NULL, cursor VARCHAR(128), "
        "updated_at DATETIME NOT NULL, "
        "CONSTRAINT pk_calendar_alert_refresh_state PRIMARY KEY (stream), "
        "CONSTRAINT ck_calendar_alert_refresh_state_calendar_alert_refresh_stream "
        "CHECK (stream IN ('events')))"
    )


def _partial_group(connection: sa.Connection) -> None:
    connection.exec_driver_sql("DROP TABLE calendar_alert_operations")


def _wrong_display_index(connection: sa.Connection) -> None:
    connection.exec_driver_sql("DROP INDEX ix_calendar_display_household_status")
    connection.exec_driver_sql(
        "CREATE INDEX ix_calendar_display_household_status "
        "ON calendar_displays (household_id)"
    )


def _wrong_ics_unique_constraint(connection: sa.Connection) -> None:
    ddl = connection.execute(
        text(
            "SELECT sql FROM sqlite_master "
            "WHERE type='table' AND name='calendar_ics_import_previews'"
        )
    ).scalar_one()
    malformed = ddl.replace(
        "UNIQUE (household_id, owner_user_id, operation_id)",
        "UNIQUE (household_id, owner_user_id, request_hash)",
    )
    assert malformed != ddl
    connection.exec_driver_sql("DROP TABLE calendar_ics_import_previews")
    connection.exec_driver_sql(malformed)
    connection.exec_driver_sql(
        "CREATE INDEX ix_calendar_ics_preview_owner_expiry "
        "ON calendar_ics_import_previews (household_id, owner_user_id, expires_at)"
    )
    for column in ("household_id", "owner_user_id", "expires_at"):
        connection.exec_driver_sql(
            f"CREATE INDEX ix_calendar_ics_import_previews_{column} "
            f"ON calendar_ics_import_previews ({column})"
        )


@pytest.mark.parametrize(
    "damage",
    [
        _wrong_index,
        _wrong_constraint,
        _partial_group,
        _wrong_display_index,
        _wrong_ics_unique_constraint,
    ],
    ids=[
        "0037-wrong-index-definition",
        "0037-wrong-check-constraint",
        "0037-partial-group",
        "0038-wrong-index-definition",
        "0039-wrong-unique-constraint",
    ],
)
def test_malformed_or_partial_preexisting_group_fails_without_advancing_or_mutating(
    database_url: str,
    damage: Callable[[sa.Connection], None],
) -> None:
    _prepare_0036(database_url)
    engine = get_engine(database_url)
    with engine.begin() as connection:
        damage(connection)
    before = _schema_sql(database_url)
    sentinel = _sentinel(database_url)

    with pytest.raises(RuntimeError):
        command.upgrade(_config(), "head")

    assert _revision(database_url) == REVISION_0036
    assert _sentinel(database_url) == sentinel
    assert _schema_sql(database_url) == before


def test_absent_group_keeps_colliding_index_failure_transactional(
    database_url: str,
) -> None:
    _prepare_0036(database_url, create_current_schema=False)
    engine = get_engine(database_url)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE calendar_index_collision (household_id INTEGER NOT NULL)"
        )
        connection.exec_driver_sql(
            "CREATE INDEX ix_calendar_reminder_preferences_household_id "
            "ON calendar_index_collision (household_id)"
        )
    before = _schema_sql(database_url)
    sentinel = _sentinel(database_url)

    with pytest.raises(sa.exc.OperationalError):
        command.upgrade(_config(), "20261218_0037")

    assert _revision(database_url) == REVISION_0036
    assert _sentinel(database_url) == sentinel
    assert _schema_sql(database_url) == before
