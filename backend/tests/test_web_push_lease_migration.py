"""Focused forward/rollback checks for the browser push lease revision."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect


BACKEND = Path(__file__).resolve().parents[1]
PREVIOUS = "20261209_0033"
REVISION = "20261209_web_push_lease"
MIGRATION = BACKEND / "alembic" / "versions" / "20261209_web_push_lease.py"


def config_for(url: str) -> Config:
    config = Config(str(BACKEND / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND / "alembic"))
    config.set_main_option("sqlalchemy.url", url)
    return config


def test_web_push_lease_revision_is_nullable_forward_migration():
    source = MIGRATION.read_text()
    assert f'revision = "{REVISION}"' in source
    assert f'down_revision = "{PREVIOUS}"' in source
    assert "lease_token" in source
    assert "nullable=True" in source
    assert "app.models" not in source
    assert "create_all" not in source


def test_upgrade_preserves_existing_queue_rows_and_round_trips(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'web-push-lease.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    config = config_for(url)
    command.upgrade(config, PREVIOUS)
    engine = create_engine(url)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """INSERT INTO notification_delivery_attempts
            (id, notification_id, channel, status, attempted_at, error_message)
            VALUES (71, 999, 'push:4', 'processing', '2031-02-03 12:00:00', 'attempts=1')"""
        )

    command.upgrade(config, REVISION)
    columns = {column["name"]: column for column in inspect(engine).get_columns("notification_delivery_attempts")}
    assert columns["lease_token"]["nullable"] is True
    with engine.connect() as connection:
        assert connection.exec_driver_sql(
            "SELECT id, channel, status, error_message, lease_token FROM notification_delivery_attempts"
        ).one() == (71, "push:4", "processing", "attempts=1", None)

    indexes = {index["name"]: index for index in inspect(engine).get_indexes("notification_delivery_attempts")}
    assert indexes["uq_notification_delivery_attempts_lease_token"]["unique"] == 1
    assert indexes["ix_notification_delivery_attempts_queue_claim"]["column_names"] == [
        "channel",
        "status",
        "attempted_at",
    ]

    command.downgrade(config, PREVIOUS)
    assert "lease_token" not in {
        column["name"] for column in inspect(engine).get_columns("notification_delivery_attempts")
    }
    with engine.connect() as connection:
        assert connection.exec_driver_sql(
            "SELECT id, channel, status, error_message FROM notification_delivery_attempts"
        ).one() == (71, "push:4", "processing", "attempts=1")

    command.upgrade(config, REVISION)
    with engine.connect() as connection:
        assert connection.exec_driver_sql(
            "SELECT id, lease_token FROM notification_delivery_attempts"
        ).one() == (71, None)
