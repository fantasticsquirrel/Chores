from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import event as sqlalchemy_event

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User, UserModuleAccess
from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
    CalendarEventTransportLeg,
)
from app.models.enums import UserRole
from app.services.calendar.access import CalendarError, actor_member, sync_household_members
from app.services.calendar.read import read_authorized_range
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def range_session(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-range.db'}")
    monkeypatch.setenv("SECRET_KEY", "r" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Range home", timezone="Europe/Berlin")
        child = Child(household_id=household.id, name="Sam", active=True)
        sibling = Child(household_id=household.id, name="Jo", active=True)
        session.add_all((child, sibling))
        session.flush()
        parent = User(
            household_id=household.id,
            email="range-parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        admin = User(
            household_id=household.id,
            email="range-admin@example.test",
            password_hash="unused",
            role=UserRole.PARENT_ADMIN,
        )
        child_user = User(
            household_id=household.id,
            email="range-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        sibling_user = User(
            household_id=household.id,
            email="range-sibling@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=sibling.id,
        )
        session.add_all((parent, admin, child_user, sibling_user))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session, household_id=household.id, module_key="calendar", enabled=True
        )
        sync_household_members(session, household_id=household.id)
        session.commit()
        yield session, parent, admin, child_user, sibling_user


def _event(
    session,
    *,
    actor: User,
    title: str,
    start: datetime,
    viewer_id: str,
    school: bool = False,
) -> CalendarEvent:
    creator = actor_member(session, actor)
    row = CalendarEvent(
        household_id=actor.household_id,
        created_by_member_id=creator.id,
        organizer_member_id=creator.id,
        scope="selected",
        title=title,
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
        end_local=(start + timedelta(hours=1)).replace(tzinfo=None).isoformat(timespec="minutes"),
        timezone="UTC",
        start_utc=start,
        end_utc=start + timedelta(hours=1),
        tags_json='["school"]' if school else "[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
        school_link_json=(
            '{"student_member_ids":["' + viewer_id + '"],"subject_ids":[]}'
            if school
            else None
        ),
    )
    session.add(row)
    session.flush()
    session.add_all(
        (
            CalendarEventGrant(
                event_id=row.id,
                member_id=viewer_id,
                household_id=actor.household_id,
                permission="view",
            ),
            CalendarEventParticipant(
                event_id=row.id,
                member_id=viewer_id,
                household_id=actor.household_id,
                role="required",
                response="needs_action",
            ),
        )
    )
    session.flush()
    return row


def test_range_filters_visibility_before_pagination_and_binds_cursor(range_session) -> None:
    session, parent, _, child_user, sibling_user = range_session
    child_member = actor_member(session, child_user)
    sibling_member = actor_member(session, sibling_user)
    start = datetime(2027, 1, 1, 8, tzinfo=UTC)
    for index in range(12):
        _event(
            session,
            actor=parent,
            title=f"Hidden sibling {index}",
            start=start + timedelta(minutes=index),
            viewer_id=sibling_member.id,
        )
    visible = [
        _event(
            session,
            actor=parent,
            title=f"Visible {index}",
            start=start + timedelta(hours=2 + index),
            viewer_id=child_member.id,
        )
        for index in range(3)
    ]
    session.commit()

    first = read_authorized_range(
        session,
        identity=child_user,
        range_start=start,
        range_end=start + timedelta(days=2),
        limit=1,
    )
    assert [item["event_id"] for item in first["occurrences"]] == [visible[0].id]
    assert first["next_cursor"] is not None
    second = read_authorized_range(
        session,
        identity=child_user,
        range_start=start,
        range_end=start + timedelta(days=2),
        cursor=first["next_cursor"],
        limit=1,
    )
    assert [item["event_id"] for item in second["occurrences"]] == [visible[1].id]

    with pytest.raises(CalendarError) as changed_query:
        read_authorized_range(
            session,
            identity=child_user,
            range_start=start,
            range_end=start + timedelta(days=2),
            tags=["different"],
            cursor=first["next_cursor"],
            limit=1,
        )
    assert changed_query.value.code == "validation_error"
    with pytest.raises(CalendarError) as changed_actor:
        read_authorized_range(
            session,
            identity=sibling_user,
            range_start=start,
            range_end=start + timedelta(days=2),
            cursor=first["next_cursor"],
            limit=1,
        )
    assert changed_actor.value.code == "validation_error"


def test_homeschool_filter_requires_current_parent_source_grant(range_session) -> None:
    session, parent, admin, child_user, _ = range_session
    child_member = actor_member(session, child_user)
    start = datetime(2027, 2, 1, 9, tzinfo=UTC)
    school = _event(
        session,
        actor=parent,
        title="School plan",
        start=start,
        viewer_id=child_member.id,
        school=True,
    )
    _event(
        session,
        actor=parent,
        title="Ordinary plan",
        start=start + timedelta(hours=2),
        viewer_id=child_member.id,
    )
    session.commit()

    for actor in (parent, admin):
        result = read_authorized_range(
            session,
            identity=actor,
            range_start=start - timedelta(days=1),
            range_end=start + timedelta(days=1),
            homeschool_only=True,
        )
        assert [item["event_id"] for item in result["occurrences"]] == [school.id]
        assert "school_link" in result["occurrences"][0]

    session.merge(
        UserModuleAccess(
            user_id=child_user.id,
            module_key="homeschool",
            can_view=True,
            can_manage=True,
        )
    )
    session.merge(
        UserModuleAccess(
            user_id=parent.id,
            module_key="homeschool",
            can_view=False,
            can_manage=False,
        )
    )
    session.commit()
    for actor in (child_user, parent):
        result = read_authorized_range(
            session,
            identity=actor,
            range_start=start - timedelta(days=1),
            range_end=start + timedelta(days=1),
            homeschool_only=True,
        )
        assert result == {"occurrences": [], "next_cursor": None}

    ordinary = read_authorized_range(
        session,
        identity=parent,
        range_start=start - timedelta(days=1),
        range_end=start + timedelta(days=1),
    )
    assert len(ordinary["occurrences"]) == 2
    school_item = next(
        item for item in ordinary["occurrences"] if item["event_id"] == school.id
    )
    assert "school_link" not in school_item


def test_range_query_growth_is_bounded_and_read_only(range_session) -> None:
    session, parent, _, child_user, _ = range_session
    child_member = actor_member(session, child_user)
    start = datetime(2027, 3, 1, 8, tzinfo=UTC)

    def measured(count: int) -> tuple[int, list[str]]:
        for index in range(count):
            _event(
                session,
                actor=parent,
                title=f"Scale {count}-{index}",
                start=start + timedelta(minutes=index),
                viewer_id=child_member.id,
            )
        session.commit()
        statements: list[str] = []

        def capture(_conn, _cursor, statement, _params, _context, _many):
            statements.append(statement.lstrip().split(None, 1)[0].upper())

        sqlalchemy_event.listen(session.bind, "before_cursor_execute", capture)
        try:
            page = read_authorized_range(
                session,
                identity=child_user,
                range_start=start - timedelta(days=1),
                range_end=start + timedelta(days=2),
                limit=500,
            )
        finally:
            sqlalchemy_event.remove(session.bind, "before_cursor_execute", capture)
        return len(page["occurrences"]), statements

    small_count, small_statements = measured(3)
    large_count, large_statements = measured(40)
    assert small_count == 3
    assert large_count == 43
    assert set(large_statements) == {"SELECT"}
    assert len(large_statements) <= 40
    assert len(large_statements) <= len(small_statements) + 4


def test_range_bound_is_based_on_local_calendar_days_across_dst(range_session) -> None:
    session, parent, _, _, _ = range_session
    zone = ZoneInfo("Europe/Berlin")
    local_start = datetime(2027, 9, 1, tzinfo=zone)
    local_end = datetime(2027, 11, 2, tzinfo=zone)
    result = read_authorized_range(
        session,
        identity=parent,
        range_start=local_start.astimezone(UTC),
        range_end=local_end.astimezone(UTC),
    )
    assert result == {"occurrences": [], "next_cursor": None}


def test_range_conflict_indicator_uses_actual_transport_interval(range_session) -> None:
    session, parent, _, child_user, _ = range_session
    child_member = actor_member(session, child_user)
    parent_member = actor_member(session, parent)
    start = datetime(2027, 4, 5, 10, tzinfo=UTC)
    driven = _event(
        session,
        actor=parent,
        title="Driven appointment",
        start=start,
        viewer_id=child_member.id,
    )
    session.add(
        CalendarEventTransportLeg(
            event_id=driven.id,
            household_id=parent.household_id,
            driver_member_id=parent_member.id,
            kind="dropoff",
            start_local="2027-04-05T09:30",
            end_local="2027-04-05T10:00",
            timezone="UTC",
            resource_ids_json="[]",
        )
    )
    competing = _event(
        session,
        actor=parent,
        title="Parent appointment",
        start=datetime(2027, 4, 5, 9, 45, tzinfo=UTC),
        viewer_id=parent_member.id,
    )
    session.commit()

    result = read_authorized_range(
        session,
        identity=parent,
        range_start=start - timedelta(days=1),
        range_end=start + timedelta(days=1),
        conflict=True,
    )
    assert {item["event_id"] for item in result["occurrences"]} == {
        driven.id,
        competing.id,
    }
    assert all(item["has_conflict"] for item in result["occurrences"])
