from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models import (
    CalendarEvent,
    CalendarReminderTrigger,
    CalendarTemplate,
    Child,
    Notification,
    User,
)
from app.models.enums import UserRole
from app.security import hash_password
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-template-password"
ROOT = "/chore-api/calendar/templates"


def _payload(operation_id: str = "save-library") -> dict:
    return {
        "operation_id": operation_id,
        "template": {
            "name": "Library club",
            "title": "Library club",
            "color": "#6d5bd0",
            "tags": ["school"],
            "all_day": False,
            "duration_minutes": 60,
            "reminder_rules": [
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ],
        },
    }


@pytest.fixture
def templates_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'templates-api.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Template API home")
        other_household = household_with_owner(session, name="Other home")
        alex = Child(household_id=household.id, name="Alex", active=True)
        riley = Child(household_id=household.id, name="Riley", active=True)
        session.add_all((alex, riley))
        session.flush()
        users = {
            "parent": User(
                household_id=household.id,
                email="template-parent@example.test",
                role=UserRole.PARENT,
                password_hash=hash_password(PASSWORD),
            ),
            "viewer": User(
                household_id=household.id,
                email="template-viewer@example.test",
                role=UserRole.PARENT,
                password_hash=hash_password(PASSWORD),
            ),
            "alex": User(
                household_id=household.id,
                email="template-alex@example.test",
                role=UserRole.CHILD,
                child_id=alex.id,
                password_hash=hash_password(PASSWORD),
            ),
            "riley": User(
                household_id=household.id,
                email="template-riley@example.test",
                role=UserRole.CHILD,
                child_id=riley.id,
                password_hash=hash_password(PASSWORD),
            ),
            "outsider": User(
                household_id=other_household.id,
                email="template-outsider@example.test",
                role=UserRole.PARENT,
                password_hash=hash_password(PASSWORD),
            ),
        }
        session.add_all(users.values())
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        modules.set_household_access(
            session,
            household_id=other_household.id,
            module_key="calendar",
            enabled=True,
        )
        modules.set_user_access(
            session,
            users["viewer"],
            "calendar",
            can_view=True,
            can_manage=False,
        )
        session.commit()
        ids = {key: user.id for key, user in users.items()}
        ids["household"] = household.id
    with TestClient(create_app()) as client:
        yield client, factory, ids


def _login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def test_routes_and_strict_schema_are_registered() -> None:
    schema = create_app().openapi()
    assert set(schema["paths"]["/chore-api/calendar/templates"]) == {
        "get",
        "post",
    }
    assert set(schema["paths"]["/chore-api/calendar/templates/{template_id}"]) == {
        "delete"
    }
    properties = schema["components"]["schemas"]["CalendarTemplateWrite"]["properties"]
    assert set(properties) == {
        "name",
        "title",
        "color",
        "tags",
        "all_day",
        "duration_minutes",
        "reminder_rules",
    }


def test_personal_roundtrip_replay_stale_delete_and_no_event_side_effects(
    templates_api,
) -> None:
    client, factory, _ = templates_api
    headers = _login(client, "template-parent@example.test")
    with factory() as session:
        before = {
            "events": session.scalar(select(func.count()).select_from(CalendarEvent)),
            "triggers": session.scalar(
                select(func.count()).select_from(CalendarReminderTrigger)
            ),
            "notices": session.scalar(select(func.count()).select_from(Notification)),
        }

    created = client.post(ROOT, json=_payload(), headers=headers)
    assert created.status_code == 201, created.text
    template = created.json()["result"]
    assert created.json()["replayed"] is False
    assert template == {
        "id": template["id"],
        "version": 1,
        **_payload()["template"],
    }
    replay = client.post(ROOT, json=_payload(), headers=headers)
    assert replay.status_code == 201
    assert replay.json()["replayed"] is True
    assert replay.json()["result"] == template
    reused = client.post(
        ROOT,
        json={**_payload(), "template": {**_payload()["template"], "title": "Changed"}},
        headers=headers,
    )
    assert reused.status_code == 409
    assert reused.json()["error"]["code"] == "operation_reused"
    assert client.get(ROOT).json() == {"items": [template]}

    stale = client.request(
        "DELETE",
        f"{ROOT}/{template['id']}",
        json={"operation_id": "delete-library", "expected_version": 2},
        headers=headers,
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["current_version"] == 1
    deleted = client.request(
        "DELETE",
        f"{ROOT}/{template['id']}",
        json={"operation_id": "delete-library", "expected_version": 1},
        headers=headers,
    )
    assert deleted.status_code == 200
    delete_replay = client.request(
        "DELETE",
        f"{ROOT}/{template['id']}",
        json={"operation_id": "delete-library", "expected_version": 1},
        headers=headers,
    )
    assert delete_replay.status_code == 200
    assert delete_replay.json()["replayed"] is True
    assert client.get(ROOT).json() == {"items": []}

    with factory() as session:
        after = {
            "events": session.scalar(select(func.count()).select_from(CalendarEvent)),
            "triggers": session.scalar(
                select(func.count()).select_from(CalendarReminderTrigger)
            ),
            "notices": session.scalar(select(func.count()).select_from(Notification)),
        }
    assert after == before


def test_children_and_parents_cannot_read_or_delete_another_actors_template(
    templates_api,
) -> None:
    client, _, _ = templates_api
    parent_headers = _login(client, "template-parent@example.test")
    template_id = client.post(ROOT, json=_payload(), headers=parent_headers).json()[
        "result"
    ]["id"]

    for email in (
        "template-viewer@example.test",
        "template-alex@example.test",
        "template-riley@example.test",
        "template-outsider@example.test",
    ):
        headers = _login(client, email)
        if email == "template-viewer@example.test":
            assert client.get(ROOT).status_code == 403
            assert (
                client.post(
                    ROOT, json=_payload("viewer-save"), headers=headers
                ).status_code
                == 403
            )
            continue
        assert client.get(ROOT).json() == {"items": []}
        hidden = client.request(
            "DELETE",
            f"{ROOT}/{template_id}",
            json={"operation_id": f"delete-{email}", "expected_version": 1},
            headers=headers,
        )
        assert hidden.status_code == 404
        assert hidden.json()["error"]["code"] == "not_found"

    child_headers = _login(client, "template-alex@example.test")
    child_payload = _payload("alex-save")
    child_payload["template"]["name"] = "My library club"
    assert client.post(ROOT, json=child_payload, headers=child_headers).status_code == 201
    assert len(client.get(ROOT).json()["items"]) == 1
    _login(client, "template-riley@example.test")
    assert client.get(ROOT).json() == {"items": []}


@pytest.mark.parametrize(
    "field",
    [
        "start",
        "date",
        "timezone",
        "participants",
        "invitees",
        "private_notes",
        "meeting_url",
        "recurrence",
        "event_id",
        "resource_reservations",
    ],
)
def test_sensitive_and_scheduling_fields_are_rejected_without_echo(
    templates_api, field
) -> None:
    client, _, _ = templates_api
    headers = _login(client, "template-parent@example.test")
    payload = _payload(f"reject-{field}")
    payload["template"][field] = "private-marker"
    response = client.post(ROOT, json=payload, headers=headers)
    assert response.status_code == 422
    assert "private-marker" not in response.text


def test_disabled_account_and_revoked_manage_permission_block_fresh_replay(
    templates_api,
) -> None:
    client, factory, ids = templates_api
    headers = _login(client, "template-parent@example.test")
    assert client.post(ROOT, json=_payload(), headers=headers).status_code == 201
    with factory() as session:
        parent = session.get(User, ids["parent"])
        ModuleService().set_user_access(
            session, parent, "calendar", can_view=True, can_manage=False
        )
        session.commit()
    assert client.get(ROOT).status_code == 403
    assert client.post(ROOT, json=_payload(), headers=headers).status_code == 403

    outsider_headers = _login(client, "template-outsider@example.test")
    with factory() as session:
        session.get(User, ids["outsider"]).active = False
        session.commit()
    assert client.post(
        ROOT, json=_payload("disabled-save"), headers=outsider_headers
    ).status_code == 401
