from __future__ import annotations

from datetime import date
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models.calendar import CalendarMember
from app.models.discovery import DiscoveryExplorationAccess
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.security import hash_password
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-source-options-password"


def _member(household_id: int, child_id: int, name: str) -> CalendarMember:
    return CalendarMember(
        id=str(uuid4()),
        household_id=household_id,
        kind="child",
        child_id=child_id,
        display_name=name,
        accent="#3569a8",
        active_from=date(2026, 1, 1),
    )


@pytest.fixture
def source_api_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv(
        "DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-source-api.sqlite'}"
    )
    monkeypatch.setenv("SECRET_KEY", "o" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        home = household_with_owner(session, name="Home", timezone="UTC")
        other = household_with_owner(session, name="Other", timezone="UTC")
        first = Child(household_id=home.id, name="Duplicate", active=True)
        second = Child(household_id=home.id, name="Duplicate", active=True)
        foreign = Child(household_id=other.id, name="Duplicate", active=True)
        session.add_all((first, second, foreign))
        session.flush()
        password_hash = hash_password(PASSWORD)
        parent = User(
            household_id=home.id,
            email="source-parent@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT,
            active=True,
        )
        read_only = User(
            household_id=home.id,
            email="source-readonly@example.test",
            password_hash=password_hash,
            role=UserRole.PARENT,
            active=True,
        )
        child_user = User(
            household_id=home.id,
            email="source-child@example.test",
            password_hash=password_hash,
            role=UserRole.CHILD,
            child_id=first.id,
            active=True,
        )
        session.add_all((parent, read_only, child_user))
        session.flush()
        first_member = _member(home.id, first.id, "Shared alias")
        second_member = _member(home.id, second.id, "Shared alias")
        foreign_member = _member(other.id, foreign.id, "Shared alias")
        session.add_all((first_member, second_member, foreign_member))
        modules = ModuleService()
        modules.ensure_catalog(session)
        for household_id in (home.id, other.id):
            modules.set_household_access(
                session,
                household_id=household_id,
                module_key="calendar",
                enabled=True,
            )
        modules.set_household_access(
            session,
            household_id=home.id,
            module_key="discovery-lab",
            enabled=True,
        )
        modules.set_user_access(
            session,
            parent,
            "chores",
            can_view=False,
            can_manage=False,
        )
        modules.set_user_access(
            session,
            read_only,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        session.add_all(
            (
                DiscoveryExplorationAccess(
                    household_id=home.id,
                    child_id=first.id,
                    exploration_id="gravity",
                    enabled=False,
                ),
                DiscoveryExplorationAccess(
                    household_id=home.id,
                    child_id=second.id,
                    exploration_id="orbital-mechanics",
                    enabled=False,
                ),
            )
        )
        session.commit()
        ids = {
            "first_member": first_member.id,
            "second_member": second_member.id,
            "foreign_member": foreign_member.id,
            "cold_member": str(uuid4()),
        }
    with TestClient(create_app()) as client:
        yield client, ids


def _login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def _payload(ids: dict[str, str]) -> dict:
    return {
        "kind": "discovery_activity",
        "selected_child_member_ids": [ids["first_member"], ids["second_member"]],
    }


def test_source_options_require_csrf_and_return_only_intersection(source_api_env) -> None:
    client, ids = source_api_env
    headers = _login(client, "source-parent@example.test")
    without_csrf = client.post("/chore-api/calendar/source-options", json=_payload(ids))
    assert without_csrf.status_code == 403
    assert without_csrf.json()["detail"] == "CSRF token missing or invalid."

    response = client.post(
        "/chore-api/calendar/source-options", json=_payload(ids), headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    option_ids = {option["source_id"] for option in body["options"]}
    assert body["kind"] == "discovery_activity"
    assert "reflection-refraction" in option_ids
    assert "gravity" not in option_ids
    assert "orbital-mechanics" not in option_ids
    assert set(body) == {"kind", "options"}
    assert all(set(option) == {"kind", "source_id", "title"} for option in body["options"])


@pytest.mark.parametrize(
    ("email", "expected_detail"),
    [
        ("source-readonly@example.test", "Module management access denied."),
        ("source-child@example.test", "Forbidden."),
    ],
)
def test_source_options_reject_read_only_and_child_actors(
    source_api_env, email: str, expected_detail: str
) -> None:
    client, ids = source_api_env
    headers = _login(client, email)
    response = client.post(
        "/chore-api/calendar/source-options", json=_payload(ids), headers=headers
    )
    assert response.status_code == 403
    assert response.json()["detail"] == expected_detail


@pytest.mark.parametrize("member_key", ["foreign_member", "cold_member"])
def test_source_options_fail_closed_for_foreign_and_cold_members(
    source_api_env, member_key: str
) -> None:
    client, ids = source_api_env
    headers = _login(client, "source-parent@example.test")
    response = client.post(
        "/chore-api/calendar/source-options",
        json={
            "kind": "discovery_activity",
            "selected_child_member_ids": [ids[member_key]],
        },
        headers=headers,
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Calendar member not found."


def test_source_options_reject_duplicate_member_ids(source_api_env) -> None:
    client, ids = source_api_env
    headers = _login(client, "source-parent@example.test")
    response = client.post(
        "/chore-api/calendar/source-options",
        json={
            "kind": "discovery_activity",
            "selected_child_member_ids": [ids["first_member"], ids["first_member"]],
        },
        headers=headers,
    )
    assert response.status_code == 422
