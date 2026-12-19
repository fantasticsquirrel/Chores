from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models import Child, User, UserModuleAccess
from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
)
from app.models.enums import UserRole
from app.models.homeschool import HomeschoolSubject
from app.security import hash_password
from app.services.calendar.members import actor_member, sync_household_members
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-actions-password"


@pytest.fixture
def actions_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'actions.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Action home", timezone="Europe/Berlin"
        )
        other_household = household_with_owner(
            session, name="Other action home", timezone="UTC"
        )
        admin = session.get(User, household.owner_user_id)
        outsider = session.get(User, other_household.owner_user_id)
        assert admin is not None and outsider is not None
        admin.email = "actions-admin@example.test"
        admin.password_hash = hash_password(PASSWORD)
        outsider.email = "actions-outsider@example.test"
        outsider.password_hash = hash_password(PASSWORD)

        manager_child = Child(
            household_id=household.id, name="Manager child", active=True
        )
        viewer_child = Child(
            household_id=household.id, name="Viewer child", active=True
        )
        session.add_all((manager_child, viewer_child))
        session.flush()
        parent = User(
            household_id=household.id,
            email="actions-parent@example.test",
            password_hash=hash_password(PASSWORD),
            role=UserRole.PARENT,
        )
        manager = User(
            household_id=household.id,
            email="actions-manager-child@example.test",
            password_hash=hash_password(PASSWORD),
            role=UserRole.CHILD,
            child_id=manager_child.id,
        )
        viewer = User(
            household_id=household.id,
            email="actions-viewer-child@example.test",
            password_hash=hash_password(PASSWORD),
            role=UserRole.CHILD,
            child_id=viewer_child.id,
        )
        session.add_all((parent, manager, viewer))
        session.flush()

        modules = ModuleService()
        modules.ensure_catalog(session)
        for household_id in (household.id, other_household.id):
            modules.set_household_access(
                session,
                household_id=household_id,
                module_key="calendar",
                enabled=True,
            )
        session.merge(
            UserModuleAccess(
                user_id=viewer.id,
                module_key="calendar",
                can_view=True,
                can_manage=False,
            )
        )
        sync_household_members(session, household_id=household.id)
        parent_member = actor_member(session, parent)
        manager_member = actor_member(session, manager)
        viewer_member = actor_member(session, viewer)
        start = datetime(2027, 1, 12, 14, tzinfo=UTC)
        shared = CalendarEvent(
            household_id=household.id,
            created_by_member_id=parent_member.id,
            organizer_member_id=parent_member.id,
            scope="selected",
            title="Shared action plan",
            description="Public detail",
            private_notes="Creator-only note",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2027-01-12T15:00",
            end_local="2027-01-12T16:00",
            timezone="Europe/Berlin",
            start_utc=start,
            end_utc=start + timedelta(hours=1),
            tags_json="[]",
            reminder_rules_json='[{"kind":"at_start","channels":["in_app"]}]',
            screen_mode="hidden",
            version=1,
        )
        session.add(shared)
        session.flush()
        for member in (manager_member, viewer_member):
            session.add(
                CalendarEventGrant(
                    event_id=shared.id,
                    member_id=member.id,
                    household_id=household.id,
                    permission="view",
                )
            )
        session.add(
            CalendarEventParticipant(
                event_id=shared.id,
                member_id=manager_member.id,
                household_id=household.id,
                role="required",
                response="needs_action",
            )
        )
        personal = CalendarEvent(
            household_id=household.id,
            created_by_member_id=manager_member.id,
            organizer_member_id=manager_member.id,
            scope="personal",
            title="Private plan to share",
            private_notes="Child creator note",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2027-01-12T17:00",
            end_local="2027-01-12T18:00",
            timezone="Europe/Berlin",
            start_utc=start + timedelta(hours=2),
            end_utc=start + timedelta(hours=3),
            tags_json="[]",
            reminder_rules_json='[{"kind":"at_start","channels":["in_app"]}]',
            screen_mode="hidden",
            version=1,
        )
        session.add(personal)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=personal.id,
                member_id=manager_member.id,
                household_id=household.id,
                role="required",
                response="needs_action",
            )
        )
        subject = HomeschoolSubject(
            household_id=household.id,
            name="Action subject",
            color="#3355aa",
            active=True,
        )
        session.add(subject)
        session.commit()
        event_ids = {
            "shared": shared.id,
            "personal": personal.id,
            "student_member": manager_member.id,
            "subject": subject.id,
        }

    with TestClient(create_app()) as client:
        yield client, factory, event_ids


def _login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def _detail(client: TestClient, event_id: str) -> dict:
    response = client.get(f"/chore-api/calendar/events/{event_id}")
    assert response.status_code == 200, response.text
    return response.json()["event"]


def _range_item(client: TestClient, event_id: str) -> dict:
    response = client.get(
        "/chore-api/calendar/range",
        params={
            "start": "2027-01-12",
            "end": "2027-01-13",
            "timezone": "Europe/Berlin",
        },
    )
    assert response.status_code == 200, response.text
    return next(
        item for item in response.json()["occurrences"] if item["event_id"] == event_id
    )


def _search_item(client: TestClient, event_id: str) -> dict:
    response = client.get(
        "/chore-api/calendar/search",
        params={
            "q": "Shared action",
            "start": "2027-01-12",
            "end": "2027-01-13",
            "timezone": "Europe/Berlin",
        },
    )
    assert response.status_code == 200, response.text
    return next(item for item in response.json()["items"] if item["event_id"] == event_id)


def test_missing_capabilities_are_consistent_across_serialized_event_reads(
    actions_env,
) -> None:
    client, _, event_ids = actions_env
    event_id = event_ids["shared"]

    _login(client, "actions-manager-child@example.test")
    child_detail = _detail(client, event_id)
    assert "request_change" in child_detail["allowed_actions"]
    assert "update" not in child_detail["allowed_actions"]
    assert "private_notes" not in child_detail
    assert "reminder_rules" not in child_detail
    assert _range_item(client, event_id)["allowed_actions"] == child_detail[
        "allowed_actions"
    ]
    assert _search_item(client, event_id)["allowed_actions"] == child_detail[
        "allowed_actions"
    ]

    for email in ("actions-parent@example.test", "actions-admin@example.test"):
        _login(client, email)
        detail = _detail(client, event_id)
        assert "manage_school_link" in detail["allowed_actions"]
        assert "manage_display" in detail["allowed_actions"]
        assert _range_item(client, event_id)["allowed_actions"] == detail[
            "allowed_actions"
        ]
        assert _search_item(client, event_id)["allowed_actions"] == detail[
            "allowed_actions"
        ]


def test_actions_fail_closed_for_view_only_access_loss_and_other_household(
    actions_env,
) -> None:
    client, factory, event_ids = actions_env
    event_id = event_ids["shared"]

    _login(client, "actions-viewer-child@example.test")
    detail = _detail(client, event_id)
    assert detail["allowed_actions"] == ["view"]
    assert "private_notes" not in detail
    assert "reminder_rules" not in detail
    assert _range_item(client, event_id)["allowed_actions"] == ["view"]
    assert _search_item(client, event_id)["allowed_actions"] == ["view"]

    with factory() as session:
        viewer = session.scalar(
            select(User).where(User.email == "actions-viewer-child@example.test")
        )
        assert viewer is not None
        viewer_member = actor_member(session, viewer)
        session.execute(
            delete(CalendarEventGrant).where(
                CalendarEventGrant.event_id == event_id,
                CalendarEventGrant.member_id == viewer_member.id,
            )
        )
        session.commit()
    assert client.get(f"/chore-api/calendar/events/{event_id}").status_code == 404
    response = client.get(
        "/chore-api/calendar/range",
        params={
            "start": "2027-01-12",
            "end": "2027-01-13",
            "timezone": "Europe/Berlin",
        },
    )
    assert response.status_code == 200
    assert event_id not in {
        item["event_id"] for item in response.json()["occurrences"]
    }

    _login(client, "actions-outsider@example.test")
    assert client.get(f"/chore-api/calendar/events/{event_id}").status_code == 404


def test_child_personal_sharing_and_parent_publication_gates(actions_env) -> None:
    client, factory, event_ids = actions_env

    _login(client, "actions-manager-child@example.test")
    personal = _detail(client, event_ids["personal"])
    assert "update" in personal["allowed_actions"]
    assert "request_change" in personal["allowed_actions"]
    assert "manage_display" not in personal["allowed_actions"]
    assert "manage_school_link" not in personal["allowed_actions"]
    assert personal["private_notes"] == "Child creator note"
    assert personal["reminder_rules"]
    assert "update" not in _detail(client, event_ids["shared"])["allowed_actions"]

    with factory() as session:
        parent = session.scalar(
            select(User).where(User.email == "actions-parent@example.test")
        )
        assert parent is not None
        session.merge(
            UserModuleAccess(
                user_id=parent.id,
                module_key="homeschool",
                can_view=True,
                can_manage=False,
            )
        )
        session.commit()

    _login(client, "actions-parent@example.test")
    restricted = _detail(client, event_ids["shared"])
    assert "manage_display" in restricted["allowed_actions"]
    assert "manage_school_link" not in restricted["allowed_actions"]
    assert _range_item(client, event_ids["shared"])["allowed_actions"] == restricted[
        "allowed_actions"
    ]

    with factory() as session:
        parent = session.scalar(
            select(User).where(User.email == "actions-parent@example.test")
        )
        student = session.scalar(
            select(Child).where(Child.name == "Manager child")
        )
        assert parent is not None and student is not None
        session.merge(
            UserModuleAccess(
                user_id=parent.id,
                module_key="homeschool",
                can_view=True,
                can_manage=True,
            )
        )
        student.active = False
        session.commit()
    inactive_student = _detail(client, event_ids["shared"])
    assert "manage_school_link" not in inactive_student["allowed_actions"]
    assert _range_item(client, event_ids["shared"])[
        "allowed_actions"
    ] == inactive_student["allowed_actions"]

    with factory() as session:
        shared = session.get(CalendarEvent, event_ids["shared"])
        assert shared is not None
        shared.status = "cancelled"
        session.commit()
    cancelled = _detail(client, event_ids["shared"])
    assert "manage_display" not in cancelled["allowed_actions"]
    assert "manage_school_link" not in cancelled["allowed_actions"]
    assert "rsvp" not in cancelled["allowed_actions"]
    assert _range_item(client, event_ids["shared"])["allowed_actions"] == cancelled[
        "allowed_actions"
    ]
