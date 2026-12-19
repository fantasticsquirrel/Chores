from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import (
    CalendarEvent,
    CalendarReminderTrigger,
    CalendarTemplate,
    Child,
    Notification,
    User,
)
from app.models.enums import UserRole
from app.schemas.calendar_templates import CalendarTemplateWrite
from app.services.calendar.access import CalendarError
from app.services.calendar.templates import (
    create_template_no_commit,
    delete_template_no_commit,
    list_templates,
    owned_template,
    pack_template,
)
from household_fixtures import household_with_owner


def _template(**changes) -> CalendarTemplateWrite:
    values = {
        "name": "Library club",
        "title": "Library club",
        "color": "#6D5BD0",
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
    }
    values.update(changes)
    return CalendarTemplateWrite.model_validate(values)


@pytest.fixture
def template_store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'templates.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "t" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Template home")
        other = household_with_owner(session, name="Other home")
        child = Child(household_id=household.id, name="Alex", active=True)
        session.add(child)
        session.flush()
        parent = User(
            household_id=household.id,
            email="template-parent@example.test",
            role=UserRole.PARENT,
            password_hash="unused",
        )
        second_parent = User(
            household_id=household.id,
            email="template-second@example.test",
            role=UserRole.PARENT,
            password_hash="unused",
        )
        child_user = User(
            household_id=household.id,
            email="template-child@example.test",
            role=UserRole.CHILD,
            child_id=child.id,
            password_hash="unused",
        )
        outsider = User(
            household_id=other.id,
            email="template-outsider@example.test",
            role=UserRole.PARENT,
            password_hash="unused",
        )
        session.add_all((parent, second_parent, child_user, outsider))
        session.commit()
        ids = (parent.id, second_parent.id, child_user.id, outsider.id)
    yield factory, ids


def test_schema_rejects_sensitive_or_scheduling_fields() -> None:
    forbidden = (
        "date",
        "start",
        "timezone",
        "viewer_member_ids",
        "participants",
        "private_notes",
        "meeting_url",
        "recurrence",
        "event_id",
        "invitees",
        "resource_reservations",
    )
    for field in forbidden:
        with pytest.raises(ValidationError):
            CalendarTemplateWrite.model_validate(
                {**_template().model_dump(), field: "private-value"}
            )
    with pytest.raises(ValidationError, match="explicit None"):
        _template(
            reminder_rules=[
                {"kind": "none", "channels": ["in_app"]},
                {"kind": "at_start", "channels": ["in_app"]},
            ]
        )
    explicit_none = _template(
        reminder_rules=[{"kind": "none", "channels": ["in_app"]}]
    )
    assert explicit_none.reminder_rules[0].kind == "none"


def test_templates_are_durable_and_strictly_actor_owned(template_store) -> None:
    factory, (parent_id, second_parent_id, child_id, outsider_id) = template_store
    with factory() as session:
        parent = session.get(User, parent_id)
        second_parent = session.get(User, second_parent_id)
        child = session.get(User, child_id)
        outsider = session.get(User, outsider_id)
        before_events = session.scalar(select(func.count()).select_from(CalendarEvent))
        before_triggers = session.scalar(
            select(func.count()).select_from(CalendarReminderTrigger)
        )
        before_notices = session.scalar(select(func.count()).select_from(Notification))

        saved = create_template_no_commit(session, actor=parent, data=_template())
        session.commit()
        saved_id = saved.id
        assert pack_template(saved) == {
            "id": saved_id,
            "version": 1,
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
        }
        assert [row.id for row in list_templates(session, actor=parent)] == [saved_id]

        for other_actor in (second_parent, child, outsider):
            assert list_templates(session, actor=other_actor) == []
            with pytest.raises(CalendarError) as error:
                owned_template(session, actor=other_actor, template_id=saved_id)
            assert (error.value.code, error.value.status_code) == ("not_found", 404)

        child_saved = create_template_no_commit(
            session,
            actor=child,
            data=_template(
                name="My library club",
                reminder_rules=[{"kind": "none", "channels": ["in_app"]}],
            ),
        )
        session.commit()
        assert [row.id for row in list_templates(session, actor=child)] == [
            child_saved.id
        ]
        assert session.scalar(select(func.count()).select_from(CalendarEvent)) == before_events

        with pytest.raises(CalendarError) as stale:
            delete_template_no_commit(
                session,
                actor=parent,
                template_id=saved_id,
                expected_version=2,
            )
        assert stale.value.code == "stale_version"
        session.rollback()
        delete_template_no_commit(
            session,
            actor=parent,
            template_id=saved_id,
            expected_version=1,
        )
        session.commit()
        assert list_templates(session, actor=parent) == []
        assert session.scalar(select(func.count()).select_from(CalendarEvent)) == before_events
        assert (
            session.scalar(select(func.count()).select_from(CalendarReminderTrigger))
            == before_triggers
        )
        assert session.scalar(select(func.count()).select_from(Notification)) == before_notices

        session.add_all(
            CalendarTemplate(
                household_id=parent.household_id,
                owner_user_id=parent.id,
                name=f"Template {index}",
                name_key=f"template {index}",
                title="Bounded",
                tags_json="[]",
                all_day=True,
            )
            for index in range(50)
        )
        session.commit()
        with pytest.raises(CalendarError) as quota:
            create_template_no_commit(
                session, actor=parent, data=_template(name="One too many")
            )
        assert (quota.value.code, quota.value.status_code) == (
            "validation_error",
            422,
        )
