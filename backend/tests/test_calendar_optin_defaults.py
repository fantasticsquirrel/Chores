from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import HTTPException

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import HouseholdModuleAccess, User, UserModuleAccess
from app.models.enums import UserRole
from app.services.modules import ModuleService, household_module_default_enabled
from app.services.ops.owner_management import change_module, list_household_modules
from household_fixtures import household_with_owner


@pytest.fixture
def optin_env(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-optin.db'}")
    monkeypatch.setenv("SECRET_KEY", "o" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Opt-in home", timezone="UTC")
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        owner.role = UserRole.PARENT_ADMIN
        ModuleService().ensure_catalog(session)
        session.commit()
        yield factory, household.id, owner.id


def _enabled(rows) -> dict[str, bool]:
    return {module.key: enabled for module, enabled in rows}


def test_missing_household_rows_share_one_explicit_opt_in_default(optin_env) -> None:
    factory, household_id, owner_id = optin_env
    assert household_module_default_enabled("chores") is True
    assert household_module_default_enabled("calendar") is False
    assert household_module_default_enabled("discovery-lab") is False
    assert household_module_default_enabled("family-tree") is False

    with factory() as session:
        service = ModuleService()
        owner = session.get(User, owner_id)
        assert owner is not None
        service.set_user_access(
            session,
            owner,
            "calendar",
            can_view=True,
            can_manage=True,
        )
        session.commit()

    with factory() as session:
        family_admin = _enabled(
            ModuleService().list_household_access(session, household_id)
        )
        owner_view = {
            item["key"]: item["enabled"]
            for item in list_household_modules(session, household_id)
        }
        assert family_admin["chores"] is True
        assert owner_view["chores"] is True
        for module_key in ("calendar", "discovery-lab", "family-tree"):
            assert family_admin[module_key] is False
            assert owner_view[module_key] is False
        owner = session.get(User, owner_id)
        assert owner is not None
        assert not ModuleService().can_access_module(session, owner, "calendar")


def test_calendar_compare_and_set_toggles_both_ways_without_touching_user_override(
    optin_env,
) -> None:
    factory, household_id, owner_id = optin_env
    with factory() as session:
        owner = session.get(User, owner_id)
        assert owner is not None
        ModuleService().set_user_access(
            session,
            owner,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        session.commit()

    with factory() as session:
        enabled = change_module(
            session,
            module_key="calendar",
            household_id=household_id,
            enabled=True,
            expected_enabled=False,
        )
        session.commit()
        assert enabled["enabled"] is True
        assert enabled["effective_enabled"] is True

    with factory() as session:
        owner = session.get(User, owner_id)
        override = session.get(UserModuleAccess, (owner_id, "calendar"))
        assert owner is not None and override is not None
        assert override.can_view is True
        assert override.can_manage is False
        assert ModuleService().can_access_module(session, owner, "calendar")
        assert not ModuleService().can_access_module(
            session, owner, "calendar", manage=True
        )
        with pytest.raises(HTTPException) as stale:
            change_module(
                session,
                module_key="calendar",
                household_id=household_id,
                enabled=False,
                expected_enabled=False,
            )
        assert stale.value.status_code == 409
        session.rollback()

    with factory() as session:
        disabled = change_module(
            session,
            module_key="calendar",
            household_id=household_id,
            enabled=False,
            expected_enabled=True,
        )
        session.commit()
        assert disabled["enabled"] is False
        assert disabled["effective_enabled"] is False

    with factory() as session:
        owner = session.get(User, owner_id)
        override = session.get(UserModuleAccess, (owner_id, "calendar"))
        assert owner is not None and override is not None
        assert (override.can_view, override.can_manage) == (True, False)
        assert not ModuleService().can_access_module(session, owner, "calendar")
        rows = list(session.query(HouseholdModuleAccess).all())
        assert [(row.module_key, row.enabled) for row in rows] == [
            ("calendar", False)
        ]
