from __future__ import annotations

from datetime import date
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, select, text

from app.models import (
    CalendarChildExportGrant,
    CalendarMember,
    CalendarTemplate,
    Child,
    User,
)
from app.db import get_session_factory
from app.models.enums import UserRole
from household_fixtures import household_with_owner


def _config() -> Config:
    root = Path(__file__).resolve().parents[1]
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "alembic"))
    return config


def test_0039_to_0040_adds_only_two_empty_tables_and_downgrade_preserves_data(
    tmp_path, monkeypatch
) -> None:
    database = tmp_path / "calendar-0040.sqlite"
    url = f"sqlite:///{database}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("SECRET_KEY", "m" * 32)
    config = _config()
    command.upgrade(config, "20261218_0039")
    engine = create_engine(url)
    before = set(inspect(engine).get_table_names())

    command.upgrade(config, "20261218_0040")
    after = set(inspect(engine).get_table_names())
    assert after - before == {
        "calendar_templates",
        "calendar_child_export_grants",
    }
    assert {
        tuple(item["column_names"])
        for item in inspect(engine).get_unique_constraints("calendar_templates")
    } >= {("household_id", "owner_user_id", "name_key")}
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM calendar_templates")) == 0
        assert connection.scalar(text("SELECT count(*) FROM calendar_child_export_grants")) == 0
        assert connection.scalar(text("SELECT count(*) FROM calendar_events")) == 0
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "20261218_0040"

    factory = get_session_factory(url)
    with factory() as session:
        household = household_with_owner(session, name="Consent home")
        child = Child(household_id=household.id, name="Alex", active=True)
        session.add(child)
        session.flush()
        granting_parent = User(
            household_id=household.id,
            email="consenting-parent@example.test",
            role=UserRole.PARENT,
            password_hash="unused",
        )
        session.add(granting_parent)
        session.flush()
        member = CalendarMember(
            household_id=household.id,
            kind="child",
            child_id=child.id,
            display_name="Alex",
            accent="#6d5bd0",
            active_from=date(2026, 12, 18),
        )
        session.add(member)
        session.flush()
        grant = CalendarChildExportGrant(
            household_id=household.id,
            member_id=member.id,
            membership_active_from=member.active_from,
        )
        template = CalendarTemplate(
            household_id=household.id,
            owner_user_id=household.owner_user_id,
            name="School day",
            name_key="school day",
            title="School day",
            tags_json="[]",
            all_day=True,
        )
        session.add_all((grant, template))
        session.commit()
        assert grant.enabled is False
        assert grant.version == 1
        assert grant.granting_parent_user_id is None
        assert grant.created_at is not None and grant.updated_at is not None
        grant.enabled = True
        grant.granting_parent_user_id = granting_parent.id
        grant.granting_parent_household_id = household.id
        session.commit()
        granting_parent_id = granting_parent.id

    command.downgrade(config, "20261218_0039")
    with factory() as session:
        grant = session.scalar(select(CalendarChildExportGrant))
        assert grant is not None and grant.enabled is False and grant.version == 2
        assert session.scalar(select(CalendarTemplate)) is not None
    command.upgrade(config, "20261218_0040")
    with factory() as session:
        assert session.scalar(select(CalendarChildExportGrant)) is not None
        assert session.scalar(select(CalendarTemplate)) is not None
        session.delete(session.get(User, granting_parent_id))
        session.commit()
        assert session.scalar(select(CalendarChildExportGrant)) is None
        assert session.scalar(select(CalendarTemplate)) is not None
    engine.dispose()
