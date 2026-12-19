"""Contract tests for the additive Calendar conflict-scan migration."""

from __future__ import annotations

from datetime import date
from pathlib import Path

from alembic import command
from alembic.config import Config
import pytest
import sqlalchemy as sa
from sqlalchemy import inspect, text

from app.config import get_settings
from app.db import get_session_factory
from app.models import CalendarChildExportGrant, CalendarMember, Child
from app.models.modules import HouseholdModuleAccess
from household_fixtures import household_with_owner


PREVIOUS = "20261218_0040"
REVISION = "20261219_0041"
TABLES = {"calendar_conflict_scan_state", "calendar_conflict_witnesses"}
DUE_INDEX = "ix_calendar_conflict_scan_due"
WITNESS_KEY = (
    "household_id",
    "user_id",
    "left_event_id",
    "left_occurrence_key",
    "right_event_id",
    "right_occurrence_key",
)


def _config() -> Config:
    root = Path(__file__).resolve().parents[1]
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "alembic"))
    return config


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    url = f"sqlite:///{tmp_path / 'calendar-conflict-scan.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("SECRET_KEY", "c" * 32)
    get_settings.cache_clear()
    command.upgrade(_config(), PREVIOUS)

    engine = sa.create_engine(url, future=True)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE conflict_scan_sentinel "
            "(id INTEGER PRIMARY KEY, value TEXT NOT NULL)"
        )
        connection.execute(
            text("INSERT INTO conflict_scan_sentinel VALUES (1, 'keep')")
        )
    engine.dispose()

    factory = get_session_factory(url)
    with factory() as session:
        household = household_with_owner(session, name="Conflict scan home")
        child = Child(household_id=household.id, name="Alex", active=True)
        session.add(child)
        session.flush()
        member = CalendarMember(
            household_id=household.id,
            kind="child",
            child_id=child.id,
            display_name="Alex",
            accent="#6d5bd0",
            active_from=date(2026, 12, 19),
        )
        session.add(member)
        session.flush()
        session.add_all(
            (
                CalendarChildExportGrant(
                    household_id=household.id,
                    member_id=member.id,
                    membership_active_from=member.active_from,
                ),
                HouseholdModuleAccess(
                    household_id=household.id,
                    module_key="calendar",
                    enabled=False,
                ),
            )
        )
        session.commit()
    yield url
    get_settings.cache_clear()


def _engine(url: str) -> sa.Engine:
    return sa.create_engine(url, future=True)


def _snapshot(url: str) -> tuple[object, ...]:
    engine = _engine(url)
    with engine.connect() as connection:
        schema = tuple(
            tuple(row)
            for row in connection.execute(
                text(
                    "SELECT type,name,tbl_name,sql FROM sqlite_master "
                    "WHERE sql IS NOT NULL ORDER BY type,name"
                )
            )
        )
        sentinel_query = text("SELECT id,value FROM conflict_scan_sentinel ORDER BY id")
        sentinel = tuple(connection.execute(sentinel_query))
        grants = tuple(
            connection.execute(
                text(
                    "SELECT household_id,member_id,enabled,version "
                    "FROM calendar_child_export_grants ORDER BY household_id,member_id"
                )
            )
        )
        module_access = tuple(
            connection.execute(
                text(
                    "SELECT household_id,module_key,enabled "
                    "FROM household_module_access WHERE module_key='calendar' "
                    "ORDER BY household_id,module_key"
                )
            )
        )
        version = connection.scalar(text("SELECT version_num FROM alembic_version"))
    engine.dispose()
    return schema, sentinel, grants, module_access, version


def _assert_seed_data(snapshot: tuple[object, ...]) -> None:
    assert snapshot[1] == ((1, "keep"),)
    assert len(snapshot[2]) == 1
    household_id, member_id, enabled, version = snapshot[2][0]
    assert household_id == 1 and member_id
    assert (enabled, version) == (0, 1)
    assert snapshot[3] == ((1, "calendar", 0),)


def _assert_integrity(url: str) -> None:
    engine = _engine(url)
    with engine.connect() as connection:
        assert connection.scalar(text("PRAGMA integrity_check")) == "ok"
        assert connection.execute(text("PRAGMA foreign_key_check")).all() == []
    engine.dispose()


def _table_names(url: str) -> set[str]:
    engine = _engine(url)
    names = set(inspect(engine).get_table_names())
    engine.dispose()
    return names


def _assert_unchanged_failure(url: str, before: tuple[object, ...]) -> None:
    after = _snapshot(url)
    assert after == before
    _assert_seed_data(before)
    _assert_seed_data(after)
    assert before[4] == PREVIOUS
    _assert_integrity(url)


def test_0041_adds_exact_empty_schema_and_retains_it_across_downgrade(
    database_url: str,
) -> None:
    before = _snapshot(database_url)
    _assert_seed_data(before)
    assert before[4] == PREVIOUS
    before_tables = _table_names(database_url)

    command.upgrade(_config(), "head")

    after_upgrade = _snapshot(database_url)
    _assert_seed_data(after_upgrade)
    assert after_upgrade[4] == REVISION, "0041 must be the Alembic head"
    assert _table_names(database_url) - before_tables == TABLES
    engine = _engine(database_url)
    inspector = inspect(engine)
    due = [
        index
        for index in inspector.get_indexes("calendar_conflict_scan_state")
        if index["name"] == DUE_INDEX
    ]
    assert len(due) == 1
    assert due[0]["unique"] == 0
    assert not any(
        index["name"] == DUE_INDEX
        for index in inspector.get_indexes("calendar_conflict_witnesses")
    )
    uniques = inspector.get_unique_constraints("calendar_conflict_witnesses")
    assert [
        item
        for item in uniques
        if item["name"] and tuple(item["column_names"] or ()) == WITNESS_KEY
    ]
    with engine.connect() as connection:
        for table in TABLES:
            count = connection.scalar(text(f'SELECT count(*) FROM "{table}"'))
            assert count == 0
    engine.dispose()
    assert after_upgrade[1:4] == before[1:4]
    old_schema = {(row[0], row[1]): row[3] for row in before[0]}
    new_schema = {(row[0], row[1]): row[3] for row in after_upgrade[0]}
    assert all(new_schema[key] == ddl for key, ddl in old_schema.items())
    _assert_integrity(database_url)

    command.downgrade(_config(), PREVIOUS)
    retained = _snapshot(database_url)
    _assert_seed_data(retained)
    assert retained[4] == PREVIOUS
    assert retained[0] == after_upgrade[0]
    assert retained[1:4] == before[1:4]
    assert _table_names(database_url) >= TABLES
    command.upgrade(_config(), "head")
    reupgraded = _snapshot(database_url)
    _assert_seed_data(reupgraded)
    assert reupgraded == after_upgrade
    _assert_integrity(database_url)


def test_0041_index_name_collision_fails_without_change(database_url: str) -> None:
    engine = _engine(database_url)
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE TABLE unrelated_due_queue (due_at TEXT)")
        connection.exec_driver_sql(
            f"CREATE INDEX {DUE_INDEX} ON unrelated_due_queue (due_at)"
        )
    engine.dispose()
    before = _snapshot(database_url)

    with pytest.raises(sa.exc.OperationalError, match="already exists"):
        command.upgrade(_config(), "head")

    _assert_unchanged_failure(database_url, before)


def test_0041_partial_preexisting_group_fails_without_change(
    database_url: str,
) -> None:
    engine = _engine(database_url)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE calendar_conflict_scan_state (id INTEGER PRIMARY KEY)"
        )
    engine.dispose()
    before = _snapshot(database_url)

    with pytest.raises(RuntimeError, match="partial preexisting revision table group"):
        command.upgrade(_config(), "head")

    _assert_unchanged_failure(database_url, before)


def test_0041_malformed_full_retained_group_fails_without_change(
    database_url: str,
) -> None:
    command.upgrade(_config(), "head")
    upgraded = _snapshot(database_url)
    _assert_seed_data(upgraded)
    assert upgraded[4] == REVISION, "0041 must be the Alembic head"
    command.downgrade(_config(), PREVIOUS)
    downgraded = _snapshot(database_url)
    _assert_seed_data(downgraded)
    assert downgraded[4] == PREVIOUS
    assert _table_names(database_url) >= TABLES
    engine = _engine(database_url)
    inspector = inspect(engine)
    owner = "calendar_conflict_scan_state"
    indexes = inspector.get_indexes(owner)
    due_columns = next(
        index["column_names"] for index in indexes if index["name"] == DUE_INDEX
    )
    wrong_column = next(
        column["name"] for column in inspector.get_columns(owner)
        if column["name"] not in due_columns
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(f'DROP INDEX "{DUE_INDEX}"')
        connection.exec_driver_sql(
            f'CREATE INDEX "{DUE_INDEX}" ON "{owner}" ("{wrong_column}")'
        )
    engine.dispose()
    before = _snapshot(database_url)

    with pytest.raises(RuntimeError, match="malformed preexisting revision table"):
        command.upgrade(_config(), "head")

    _assert_unchanged_failure(database_url, before)
