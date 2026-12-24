from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import select

from household_fixtures import household_with_owner

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import app
from app.models import NotificationPreference, User
from app.models.enums import UserRole
from app.security import hash_password
from app.security.csrf import CSRF_HEADER_NAME
from app.services.notification_preferences import notification_channel_enabled


def _configure_test_settings(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'direct-chore-consent.db'}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("LOG_LEVEL", "INFO")
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()


def _seed_parent() -> int:
    settings = get_settings()
    initialize_database(settings)
    session_factory = get_session_factory(settings.database_url)
    with session_factory() as session:
        household = household_with_owner(session, name="Direct consent", timezone="UTC")
        session.add(household)
        session.flush()
        parent = User(
            household_id=household.id,
            email="parent@example.test",
            password_hash=hash_password("password123"),
            role=UserRole.PARENT,
            child_id=None,
        )
        session.add(parent)
        session.flush()
        parent_id = parent.id
        session.commit()
        return parent_id


def _login(client: TestClient) -> str:
    response = client.post(
        "/chore-api/auth/login",
        json={"email": "parent@example.test", "password": "password123"},
    )
    assert response.status_code == 200
    return response.json()["csrf_token"]


def test_direct_chore_consent_is_native_only_and_survives_browser_edits(
    tmp_path: Path,
    monkeypatch,
) -> None:
    _configure_test_settings(tmp_path, monkeypatch)
    parent_id = _seed_parent()

    with TestClient(app) as client:
        csrf = _login(client)

        initial = client.get("/chore-api/notification-settings")
        assert initial.status_code == 200
        assert initial.json()["chores"]["push_enabled"] is False
        assert "native_push_enabled" not in initial.json()["chores"]

        opted_in = client.put(
            "/chore-api/notification-settings/chores",
            headers={CSRF_HEADER_NAME: csrf},
            json={"native_push_enabled": True},
        )
        assert opted_in.status_code == 200
        assert opted_in.json()["settings"]["native_push_enabled"] is True
        assert opted_in.json()["settings"]["push_enabled"] is False

        browser_edit = client.put(
            "/chore-api/notification-settings/chores",
            headers={CSRF_HEADER_NAME: csrf},
            json={"push_enabled": True, "daily_digest_enabled": False},
        )
        assert browser_edit.status_code == 200
        assert browser_edit.json()["settings"]["native_push_enabled"] is True
        assert browser_edit.json()["settings"]["push_enabled"] is True

        browser_off = client.put(
            "/chore-api/notification-settings/chores",
            headers={CSRF_HEADER_NAME: csrf},
            json={"push_enabled": False},
        )
        assert browser_off.status_code == 200
        assert browser_off.json()["settings"]["native_push_enabled"] is True
        assert browser_off.json()["settings"]["push_enabled"] is False

        readback = client.get("/chore-api/notification-settings")
        assert readback.status_code == 200
        chores = readback.json()["chores"]
        assert chores["native_push_enabled"] is True
        assert notification_channel_enabled(chores, "native_push") is True
        assert notification_channel_enabled(chores, "browser_push") is False

    session_factory = get_session_factory(get_settings().database_url)
    with session_factory() as session:
        row = session.scalar(
            select(NotificationPreference).where(
                NotificationPreference.user_id == parent_id,
                NotificationPreference.module_key == "chores",
            )
        )
        assert row is not None
        stored = json.loads(row.settings_json)
        assert stored["native_push_enabled"] is True
        assert stored["push_enabled"] is False


def test_legacy_chore_push_and_explicit_native_override_remain_compatible(
    tmp_path: Path,
    monkeypatch,
) -> None:
    _configure_test_settings(tmp_path, monkeypatch)
    parent_id = _seed_parent()
    session_factory = get_session_factory(get_settings().database_url)

    with session_factory() as session:
        session.add(
            NotificationPreference(
                user_id=parent_id,
                module_key="chores",
                settings_json=json.dumps({"push_enabled": True}),
                updated_at=datetime.now(UTC),
            )
        )
        session.commit()

    with TestClient(app) as client:
        csrf = _login(client)
        legacy = client.get("/chore-api/notification-settings").json()["chores"]
        assert "native_push_enabled" not in legacy
        assert notification_channel_enabled(legacy, "browser_push") is True
        assert notification_channel_enabled(legacy, "native_push") is True

        native_off = client.put(
            "/chore-api/notification-settings/chores",
            headers={CSRF_HEADER_NAME: csrf},
            json={"native_push_enabled": False},
        )
        assert native_off.status_code == 200
        settings = native_off.json()["settings"]
        assert settings["push_enabled"] is True
        assert settings["native_push_enabled"] is False
        assert notification_channel_enabled(settings, "browser_push") is True
        assert notification_channel_enabled(settings, "native_push") is False

        settings_edit = client.put(
            "/chore-api/notification-settings/chores",
            headers={CSRF_HEADER_NAME: csrf},
            json={"approval_notifications_enabled": False},
        )
        assert settings_edit.status_code == 200
        assert settings_edit.json()["settings"]["native_push_enabled"] is False
