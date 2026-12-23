from __future__ import annotations

from datetime import UTC, datetime
import json
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect, select

from app.config import get_settings
from app.db import get_engine, get_session_factory, initialize_database
from app.models import Child, User, UserModuleAccess
from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
    CalendarEventSourceLink,
    CalendarMember,
)
from app.models.enums import UserRole
from app.schemas.calendar import EventChanges, EventWrite
from app.security import hash_password
from app.services.calendar.access import (
    CalendarError,
    actor_member,
    event_access,
    pack_event,
    sync_household_members,
)
from app.services.calendar.members import member_picker
from app.services.calendar.writing import (
    canonical_request_hash,
    claim_idempotency_key,
    create_event_no_commit,
    finish_idempotency_key,
    update_event_no_commit,
)
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD = "calendar-privacy-password"


@pytest.fixture
def privacy_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-privacy.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "p" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    identity_created_at = datetime(2026, 12, 1, 12, tzinfo=UTC)
    with factory() as session:
        household = household_with_owner(
            session, name="Privacy home", timezone="Europe/Berlin"
        )
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        owner.email = "adult.owner.secret@example.test"
        owner.password_hash = hash_password(PASSWORD)
        owner.created_at = identity_created_at

        child = Child(
            household_id=household.id,
            name="Avery",
            active=True,
            created_at=identity_created_at,
        )
        sibling = Child(
            household_id=household.id,
            name="Blake",
            active=True,
            created_at=identity_created_at,
        )
        session.add_all((child, sibling))
        session.flush()
        other_parent = User(
            household_id=household.id,
            email="adult.second.secret@example.test",
            role=UserRole.PARENT,
            password_hash=hash_password(PASSWORD),
            created_at=identity_created_at,
        )
        child_user = User(
            household_id=household.id,
            email="avery.login@example.test",
            role=UserRole.CHILD,
            child_id=child.id,
            password_hash=hash_password(PASSWORD),
            created_at=identity_created_at,
        )
        sibling_user = User(
            household_id=household.id,
            email="blake.login@example.test",
            role=UserRole.CHILD,
            child_id=sibling.id,
            password_hash=hash_password(PASSWORD),
            created_at=identity_created_at,
        )
        session.add_all((other_parent, child_user, sibling_user))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        session.commit()
        ids = {
            "household": household.id,
            "owner": owner.id,
            "other_parent": other_parent.id,
            "child": child.id,
            "child_user": child_user.id,
            "sibling_user": sibling_user.id,
        }

    yield factory, ids


@pytest.fixture
def privacy_env(privacy_db):
    from app.main import create_app

    factory, ids = privacy_db
    with TestClient(create_app()) as client:
        yield client, factory, ids


def _login(client: TestClient, email: str) -> dict[str, str]:
    response = client.post(
        "/chore-api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def _member_by_self(payload: dict) -> dict:
    return next(member for member in payload["members"] if member["is_self"])


def _event_write(organizer_id: str, child_id: str, *, title: str = "Private plan") -> EventWrite:
    return EventWrite.model_validate(
        {
            "title": title,
            "scope": "personal",
            "time": {
                "all_day": False,
                "start": "2026-12-20T10:00",
                "end": "2026-12-20T11:00",
                "timezone": "Europe/Berlin",
            },
            "organizer_member_id": organizer_id,
            "viewer_member_ids": [],
            "participants": [{"member_id": child_id, "role": "required"}],
            "guests": [],
            "description": "Shareable description",
            "private_notes": "Avery's private draft note",
            "place": "Public library",
            "directions_url": "https://maps.example.test/private-route",
            "meeting_url": "https://meet.example.test/private-room",
            "tags": ["school"],
            "busy_mode": "busy",
            "recurrence": None,
            "transport_legs": [],
            "resource_reservations": [],
            "reminder_rules": [
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ],
            "screen_publication": {"mode": "hidden"},
            "source_links": [],
        }
    )


def test_child_roster_uses_stable_safe_labels_and_repeated_reads_do_not_write(
    privacy_env,
) -> None:
    client, factory, ids = privacy_env
    _login(client, "avery.login@example.test")

    first = client.get("/chore-api/calendar/members")
    assert first.status_code == 200, first.text
    body = first.json()
    parent_labels = [
        member["display_name"] for member in body["members"] if member["kind"] == "parent"
    ]
    assert len(parent_labels) == 2
    assert len(set(parent_labels)) == 2
    assert all("@" not in label for label in parent_labels)
    assert all("adult.owner.secret" not in label for label in parent_labels)
    assert all("adult.second.secret" not in label for label in parent_labels)
    assert _member_by_self(body)["display_name"] == "Avery"
    assert _member_by_self(body)["can_schedule"] is True
    assert all(
        member["can_schedule"] is member["is_self"] for member in body["members"]
    )

    with factory() as session:
        before = {
            row.id: (row.display_name, row.updated_at)
            for row in session.scalars(
                select(CalendarMember).where(
                    CalendarMember.household_id == ids["household"]
                )
            )
        }
    second = client.get("/chore-api/calendar/members")
    assert second.status_code == 200, second.text
    with factory() as session:
        after = {
            row.id: (row.display_name, row.updated_at)
            for row in session.scalars(
                select(CalendarMember).where(
                    CalendarMember.household_id == ids["household"]
                )
            )
        }
    assert after == before


def test_roster_and_view_only_flags_are_safe_without_http_side_effects(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        child_user = session.get(User, ids["child_user"])
        other_parent = session.get(User, ids["other_parent"])
        owner = session.get(User, ids["owner"])
        assert child_user is not None and other_parent is not None and owner is not None
        child_payload = member_picker(session, actor=child_user)
        parent_labels = [
            item["display_name"]
            for item in child_payload["members"]
            if item["kind"] == "parent"
        ]
        assert len(parent_labels) == len(set(parent_labels)) == 2
        assert all("@" not in label for label in parent_labels)
        session.flush()
        before = {
            row.id: row.updated_at
            for row in session.scalars(
                select(CalendarMember).where(
                    CalendarMember.household_id == ids["household"]
                )
            )
        }
        member_picker(session, actor=child_user)
        session.flush()
        after = {
            row.id: row.updated_at
            for row in session.scalars(
                select(CalendarMember).where(
                    CalendarMember.household_id == ids["household"]
                )
            )
        }
        assert after == before

        session.add(
            UserModuleAccess(
                user_id=other_parent.id,
                module_key="calendar",
                can_view=True,
                can_manage=False,
            )
        )
        session.flush()
        view_only = member_picker(session, actor=other_parent)
        assert all(item["can_schedule"] is False for item in view_only["members"])
        owner_member = actor_member(session, owner)
        child_member = actor_member(session, child_user)
        event = create_event_no_commit(
            session,
            identity=owner,
            data=EventWrite.model_validate(
                {
                    **_event_write(owner_member.id, child_member.id).model_dump(
                        mode="json"
                    ),
                    "scope": "family",
                    "organizer_member_id": owner_member.id,
                }
            ),
        )
        packed = pack_event(session, event=event, actor=other_parent)
        assert packed["allowed_actions"] == ["view"]
        assert not {
            "private_notes",
            "reminder_rules",
            "directions_url",
            "meeting_url",
        }.intersection(packed)


def test_view_only_calendar_grant_never_advertises_scheduling_or_event_writes(
    privacy_env,
) -> None:
    client, factory, ids = privacy_env
    with factory() as session:
        session.add(
            UserModuleAccess(
                user_id=ids["other_parent"],
                module_key="calendar",
                can_view=True,
                can_manage=False,
            )
        )
        owner = session.get(User, ids["owner"])
        child_user = session.get(User, ids["child_user"])
        assert owner is not None and child_user is not None
        sync_household_members(session, household_id=ids["household"])
        child_member = actor_member(session, child_user)
        owner_member = actor_member(session, owner)
        event = create_event_no_commit(
            session,
            identity=owner,
            data=EventWrite.model_validate(
                {
                    **_event_write(owner_member.id, child_member.id).model_dump(mode="json"),
                    "scope": "family",
                    "organizer_member_id": owner_member.id,
                }
            ),
        )
        event.private_notes = "Owner-only note"
        session.commit()
        event_id = event.id

    _login(client, "adult.second.secret@example.test")
    roster = client.get("/chore-api/calendar/members")
    assert roster.status_code == 200, roster.text
    assert all(member["can_schedule"] is False for member in roster.json()["members"])
    detail = client.get(f"/chore-api/calendar/events/{event_id}")
    assert detail.status_code == 200, detail.text
    packed = detail.json()["event"]
    assert packed["allowed_actions"] == ["view"]
    assert "private_notes" not in packed
    assert "reminder_rules" not in packed
    assert "directions_url" not in packed
    assert "meeting_url" not in packed


def test_promoted_child_plan_keeps_personal_fields_private_and_sibling_hidden(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        child_user = session.get(User, ids["child_user"])
        sibling_user = session.get(User, ids["sibling_user"])
        parent = session.get(User, ids["owner"])
        assert child_user is not None and sibling_user is not None and parent is not None
        child_member = actor_member(session, child_user)
        event = create_event_no_commit(
            session,
            identity=child_user,
            data=_event_write(child_member.id, child_member.id),
        )
        update_event_no_commit(
            session,
            event=event,
            identity=parent,
            data=EventChanges(scope="family"),
            expected_version=1,
        )
        session.add(
            CalendarEventSourceLink(
                event_id=event.id,
                household_id=event.household_id,
                kind="recipe",
                source_id="987654",
                safe_label="Secret recipe",
            )
        )
        event.school_link_json = json.dumps(
            {
                "student_member_ids": [child_member.id],
                "subject_ids": ["private-subject"],
                "attendance_backrefs": [],
            }
        )
        session.add(
            UserModuleAccess(
                user_id=parent.id,
                module_key="homeschool",
                can_view=False,
                can_manage=False,
            )
        )
        session.flush()
        owner_payload = pack_event(session, event=event, actor=child_user)
        assert owner_payload["private_notes"] == "Avery's private draft note"
        assert owner_payload["reminder_rules"]
        assert owner_payload["directions_url"].endswith("/private-route")
        assert owner_payload["meeting_url"].endswith("/private-room")

        parent_payload = pack_event(session, event=event, actor=parent)
        for field in (
            "private_notes",
            "reminder_rules",
            "directions_url",
            "meeting_url",
            "school_link",
        ):
            assert field not in parent_payload
        assert parent_payload["source_links"] == []

        event.scope = "selected"
        session.execute(
            CalendarEventGrant.__table__.delete().where(
                CalendarEventGrant.event_id == event.id
            )
        )
        session.execute(
            CalendarEventParticipant.__table__.delete().where(
                CalendarEventParticipant.event_id == event.id
            )
        )
        session.flush()
        with pytest.raises(CalendarError) as hidden:
            pack_event(session, event=event, actor=sibling_user)
        assert hidden.value.code == "not_found"


def test_child_personal_plan_is_supervised_without_disclosing_private_fields(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        child_user = session.get(User, ids["child_user"])
        sibling_user = session.get(User, ids["sibling_user"])
        managing_parent = session.get(User, ids["owner"])
        viewing_parent = session.get(User, ids["other_parent"])
        assert (
            child_user is not None
            and sibling_user is not None
            and managing_parent is not None
            and viewing_parent is not None
        )
        session.add(
            UserModuleAccess(
                user_id=viewing_parent.id,
                module_key="calendar",
                can_view=True,
                can_manage=False,
            )
        )
        child_member = actor_member(session, child_user)
        event = create_event_no_commit(
            session,
            identity=child_user,
            data=_event_write(child_member.id, child_member.id),
        )
        session.flush()

        child_access = event_access(session, event=event, actor=child_user)
        managing_access = event_access(session, event=event, actor=managing_parent)
        viewing_access = event_access(session, event=event, actor=viewing_parent)
        assert child_access.can_view is True
        assert child_access.can_manage is True
        assert child_access.can_view_private is True
        assert managing_access.can_view is True
        assert managing_access.can_manage is True
        assert managing_access.can_view_private is False
        assert viewing_access.can_view is True
        assert viewing_access.can_manage is False
        assert viewing_access.can_view_private is False
        assert all(
            type(value) is bool
            for access in (child_access, managing_access, viewing_access)
            for value in (
                access.can_view,
                access.can_manage,
                access.can_view_private,
                access.module_can_manage,
            )
        )

        child_payload = pack_event(session, event=event, actor=child_user)
        assert child_payload["description"] == "Shareable description"
        assert child_payload["private_notes"] == "Avery's private draft note"
        assert child_payload["reminder_rules"]
        assert child_payload["directions_url"].endswith("/private-route")
        assert child_payload["meeting_url"].endswith("/private-room")

        for parent in (managing_parent, viewing_parent):
            payload = pack_event(session, event=event, actor=parent)
            assert payload["description"] == "Shareable description"
            assert not {
                "private_notes",
                "reminder_rules",
                "directions_url",
                "meeting_url",
            }.intersection(payload)

        with pytest.raises(CalendarError) as sibling_hidden:
            pack_event(session, event=event, actor=sibling_user)
        assert sibling_hidden.value.code == "not_found"

        unrelated_household = household_with_owner(
            session, name="Unrelated home", timezone="Europe/Berlin"
        )
        unrelated_parent = session.get(User, unrelated_household.owner_user_id)
        assert unrelated_parent is not None
        with pytest.raises(CalendarError) as unrelated_hidden:
            pack_event(session, event=event, actor=unrelated_parent)
        assert unrelated_hidden.value.code == "not_found"


def test_family_history_uses_identity_creation_window_and_moved_members_lose_access(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        owner = session.get(User, ids["owner"])
        assert owner is not None
        owner_member = actor_member(session, owner)
        event = create_event_no_commit(
            session,
            identity=owner,
            data=EventWrite.model_validate(
                {
                    **_event_write(owner_member.id, owner_member.id).model_dump(mode="json"),
                    "scope": "family",
                    "organizer_member_id": owner_member.id,
                    "participants": [],
                    "time": {
                        "all_day": False,
                        "start": "2026-12-10T10:00",
                        "end": "2026-12-10T11:00",
                        "timezone": "Europe/Berlin",
                    },
                }
            ),
        )
        late_parent = User(
            household_id=ids["household"],
            email="joined.later@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            created_at=datetime(2026, 12, 15, 12, tzinfo=UTC),
        )
        session.add(late_parent)
        session.flush()
        sync_household_members(session, household_id=ids["household"])
        with pytest.raises(CalendarError) as prejoin:
            pack_event(session, event=event, actor=late_parent)
        assert prejoin.value.code == "not_found"

        other_household = household_with_owner(
            session, name="Moved home", timezone="Europe/Berlin"
        )
        late_parent.household_id = other_household.id
        session.flush()
        sync_household_members(session, household_id=ids["household"])
        old_member = session.scalar(
            select(CalendarMember).where(
                CalendarMember.household_id == ids["household"],
                CalendarMember.user_id == late_parent.id,
            )
        )
        assert old_member is not None
        assert old_member.active_until is not None


def test_operation_id_is_bound_to_the_addressed_event_and_replay_reauthorizes(
    privacy_env,
) -> None:
    client, factory, ids = privacy_env
    parent_headers = _login(client, "adult.owner.secret@example.test")
    members = client.get("/chore-api/calendar/members").json()["members"]
    parent_id = next(item["id"] for item in members if item["is_self"])

    def create(title: str, operation_id: str) -> str:
        payload = _event_write(parent_id, parent_id, title=title).model_dump(mode="json")
        payload.update({"scope": "family", "participants": []})
        response = client.post(
            "/chore-api/calendar/events",
            json={"operation_id": operation_id, "event": payload},
            headers=parent_headers,
        )
        assert response.status_code == 201, response.text
        return response.json()["result"]["event"]["id"]

    event_a = create("Event A", "create-a")
    event_b = create("Event B", "create-b")
    mutation = {
        "operation_id": "same-object-operation",
        "expected_version": 1,
        "edit_scope": "series",
        "changes": {"title": "Updated"},
    }
    first = client.patch(
        f"/chore-api/calendar/events/{event_a}", json=mutation, headers=parent_headers
    )
    assert first.status_code == 200, first.text
    cross_object = client.patch(
        f"/chore-api/calendar/events/{event_b}", json=mutation, headers=parent_headers
    )
    assert cross_object.status_code == 409, cross_object.text
    assert cross_object.json()["error"]["code"] == "operation_reused"
    assert client.get(f"/chore-api/calendar/events/{event_b}").json()["event"]["title"] == "Event B"

    with factory() as session:
        event = session.get(CalendarEvent, event_a)
        assert event is not None
        other_parent = session.get(User, ids["other_parent"])
        assert other_parent is not None
        other_member = actor_member(session, other_parent)
        event.scope = "selected"
        session.add(
            CalendarEventParticipant(
                event_id=event.id,
                member_id=other_member.id,
                household_id=event.household_id,
                role="required",
                response="needs_action",
            )
        )
        session.commit()

    other_headers = _login(client, "adult.second.secret@example.test")
    rsvp_payload = {
        "operation_id": "replay-after-membership-loss",
        "expected_version": 2,
        "response": "going",
    }
    rsvp = client.post(
        f"/chore-api/calendar/events/{event_a}/rsvp",
        json=rsvp_payload,
        headers=other_headers,
    )
    assert rsvp.status_code == 200, rsvp.text
    with factory() as session:
        session.execute(
            CalendarEventParticipant.__table__.delete().where(
                CalendarEventParticipant.event_id == event_a,
                CalendarEventParticipant.member_id == other_member.id,
            )
        )
        session.commit()
    replay_after_loss = client.post(
        f"/chore-api/calendar/events/{event_a}/rsvp",
        json=rsvp_payload,
        headers=other_headers,
    )
    assert replay_after_loss.status_code == 404

    with factory() as session:
        event = session.get(CalendarEvent, event_a)
        other_parent = session.get(User, ids["other_parent"])
        assert event is not None and other_parent is not None
        other_member = actor_member(session, other_parent)
        session.add(
            CalendarEventGrant(
                event_id=event.id,
                member_id=other_member.id,
                household_id=event.household_id,
                permission="view",
            )
        )
        session.commit()
    denied_write = client.patch(
        f"/chore-api/calendar/events/{event_a}",
        json={**mutation, "operation_id": "view-only-write", "expected_version": 2},
        headers=other_headers,
    )
    assert denied_write.status_code in {403, 404}


def test_rolled_back_operation_claim_does_not_reserve_the_key(privacy_db) -> None:
    factory, ids = privacy_db
    request_hash = canonical_request_hash(
        {"resource_id": "event-a", "payload": {"title": "Attempt"}}
    )
    with factory() as session:
        actor = session.get(User, ids["owner"])
        assert actor is not None
        first = claim_idempotency_key(
            session,
            household_id=ids["household"],
            actor_user_id=actor.id,
            action="event.update",
            operation_id="rolled-back-operation",
            request_hash=request_hash,
        )
        assert first.replayed is False
        session.rollback()

    with factory() as session:
        actor = session.get(User, ids["owner"])
        assert actor is not None
        retried = claim_idempotency_key(
            session,
            household_id=ids["household"],
            actor_user_id=actor.id,
            action="event.update",
            operation_id="rolled-back-operation",
            request_hash=request_hash,
        )
        assert retried.replayed is False
        finish_idempotency_key(
            session,
            claim=retried,
            status_code=200,
            response_body={"result": {"event_id": "event-a"}},
        )
        session.commit()


@pytest.mark.parametrize(
    "field,value",
    [
        ("directions_url", "javascript:alert(1)"),
        ("meeting_url", "data:text/html,secret"),
        ("meeting_url", "https://user:password@example.test/room"),
    ],
)
def test_event_links_reject_unsafe_urls(field: str, value: str) -> None:
    payload = {
        "title": "Unsafe link",
        "scope": "personal",
        "time": {
            "all_day": False,
            "start": "2026-12-20T10:00",
            "end": "2026-12-20T11:00",
            "timezone": "UTC",
        },
        field: value,
    }
    with pytest.raises(ValidationError):
        EventWrite.model_validate(payload)


def test_0035_creates_only_its_immutable_calendar_core_allowlist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_url = f"sqlite:///{tmp_path / 'calendar-0035.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("SECRET_KEY", "m" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    get_engine.cache_clear()
    get_session_factory.cache_clear()
    backend_root = Path(__file__).parents[1]
    config = Config(str(backend_root / "alembic.ini"))
    config.set_main_option("script_location", str(backend_root / "alembic"))
    config.set_main_option("sqlalchemy.url", database_url)
    command.upgrade(config, "20261213_0034")
    engine = create_engine(database_url)
    before = set(inspect(engine).get_table_names())
    command.upgrade(config, "20261218_0035")
    after = set(inspect(engine).get_table_names())
    from app.models.calendar import CALENDAR_CORE_MODELS

    assert after - before == {model.__table__.name for model in CALENDAR_CORE_MODELS}
    assert not any(
        name.startswith(("calendar_request", "calendar_alert", "calendar_display", "calendar_ics"))
        for name in after - before
    )
