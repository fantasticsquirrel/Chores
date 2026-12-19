from __future__ import annotations

import importlib.util
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect

from app.db import Base
from app.models import ALL_MODELS
from app.models.calendar_requests import (
    CalendarRequest,
    CalendarRequestOperation,
    CalendarRequestRevision,
)


_ = ALL_MODELS


def test_requests_revision_is_0036_and_round_trips_disposable_sqlite(
    tmp_path: Path,
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'requests-migration.sqlite'}")
    Base.metadata.create_all(engine)
    request_models = (
        CalendarRequestOperation,
        CalendarRequestRevision,
        CalendarRequest,
    )
    with engine.begin() as connection:
        for model in request_models:
            model.__table__.drop(connection, checkfirst=True)
        spec = importlib.util.spec_from_file_location(
            "calendar_requests_revision",
            Path(__file__).parents[1]
            / "alembic/versions/20261218_0036_calendar_requests.py",
        )
        assert spec is not None and spec.loader is not None
        revision = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(revision)
        revision.op = Operations(MigrationContext.configure(connection))
        assert revision.revision == "20261218_0036"
        assert revision.down_revision == "20261218_0035"
        revision.upgrade()
        expected = {model.__tablename__ for model in request_models}
        assert expected <= set(inspect(connection).get_table_names())
        indexes = {
            item["name"] for item in inspect(connection).get_indexes("calendar_requests")
        }
        assert "ix_calendar_requests_household_state_start" in indexes
        revision.downgrade()
        assert expected.isdisjoint(inspect(connection).get_table_names())
    engine.dispose()
