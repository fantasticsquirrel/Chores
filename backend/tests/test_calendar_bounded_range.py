from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import json

import pytest
from sqlalchemy import event as sqlalchemy_event, insert, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarMemberWindow,
    CalendarRecurrenceException,
    CalendarResource,
)
from app.models.enums import UserRole
from app.services.calendar.access import CalendarError, actor_member, sync_household_members
from app.services.calendar.read import read_authorized_range
from app.services.calendar import read_projection, read_range as read_range_module
from app.services.calendar.read_bounded_range import MAX_BOUNDED_ROOTS
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def bounded_session(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv(
        "DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-bounded-range.sqlite'}"
    )
    monkeypatch.setenv("SECRET_KEY", "r" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Bounded range home", timezone="UTC"
        )
        owner = session.scalar(select(User).where(User.id == household.owner_user_id))
        assert owner is not None
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        sync_household_members(session, household_id=household.id)
        session.commit()
        yield session, owner


def _one_off(
    session,
    *,
    owner: User,
    start: datetime,
    title: str,
    duration: timedelta = timedelta(minutes=20),
    creator: User | None = None,
    participant_id: str | None = None,
    scope: str = "family",
    tags: tuple[str, ...] = (),
) -> CalendarEvent:
    creator = creator or owner
    member = actor_member(session, creator)
    participant_id = participant_id or member.id
    row = CalendarEvent(
        household_id=owner.household_id,
        created_by_member_id=member.id,
        organizer_member_id=member.id,
        scope=scope,
        title=title,
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
        end_local=(start + duration).replace(tzinfo=None).isoformat(timespec="minutes"),
        timezone="UTC",
        start_utc=start,
        end_utc=start + duration,
        tags_json=json.dumps(tags),
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    session.add(row)
    session.flush()
    session.add(
        CalendarEventParticipant(
            event_id=row.id,
            household_id=owner.household_id,
            member_id=participant_id,
            role="required",
            response="going",
        )
    )
    return row


def _child_actor(session, owner: User) -> User:
    child = Child(household_id=owner.household_id, name="Bounded child", active=True)
    session.add(child)
    session.flush()
    user = User(
        household_id=owner.household_id,
        email="bounded-child@example.test",
        password_hash="unused",
        role=UserRole.CHILD,
        child_id=child.id,
    )
    session.add(user)
    session.flush()
    sync_household_members(session, household_id=owner.household_id)
    session.commit()
    return user


def _second_parent(session, owner: User) -> User:
    user = User(
        household_id=owner.household_id,
        email="bounded-parent@example.test",
        password_hash="unused",
        role=UserRole.PARENT,
    )
    session.add(user)
    session.flush()
    sync_household_members(session, household_id=owner.household_id)
    session.commit()
    return user


def test_first_page_materializes_only_a_bounded_projection(
    bounded_session, monkeypatch
) -> None:
    session, owner = bounded_session
    range_start = datetime(2035, 1, 1, tzinfo=UTC)
    for index in range(2_000):
        _one_off(
            session,
            owner=owner,
            start=range_start + timedelta(minutes=30 * index),
            title=f"Scaled event {index:04d}",
        )
    session.commit()

    projected_rows = 0
    original = read_projection._event_from_row

    def counted(row):
        nonlocal projected_rows
        projected_rows += 1
        return original(row)

    monkeypatch.setattr(read_projection, "_event_from_row", counted)
    statement_kinds: list[str] = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statement_kinds.append(statement.lstrip().split(None, 1)[0].upper())

    sqlalchemy_event.listen(session.bind, "before_cursor_execute", capture)
    try:
        result = read_authorized_range(
            session,
            identity=owner,
            range_start=range_start,
            range_end=range_start + timedelta(days=42),
            limit=500,
        )
    finally:
        sqlalchemy_event.remove(session.bind, "before_cursor_execute", capture)

    bounded_projected_rows = projected_rows
    monkeypatch.setattr(read_range_module, "plan_bounded_range", lambda *args, **kwargs: None)
    reference = read_authorized_range(
        session,
        identity=owner,
        range_start=range_start,
        range_end=range_start + timedelta(days=42),
        limit=500,
    )

    assert result == reference
    assert len(result["occurrences"]) == 500
    assert result["next_cursor"] is not None
    assert bounded_projected_rows == 501
    assert not {"INSERT", "UPDATE", "DELETE"}.intersection(statement_kinds)
    assert statement_kinds.count("BEGIN") == 1
    assert statement_kinds.count("SELECT") <= 24


def test_sparse_child_filter_window_and_equal_starts_match_full_path(
    bounded_session, monkeypatch
) -> None:
    session, owner = bounded_session
    child_user = _child_actor(session, owner)
    child_member = actor_member(session, child_user)
    window = session.scalar(
        select(CalendarMemberWindow).where(
            CalendarMemberWindow.member_id == child_member.id,
            CalendarMemberWindow.active_until.is_(None),
        )
    )
    assert window is not None
    window.active_from = date(2036, 2, 2)
    start = datetime(2036, 2, 1, 8, tzinfo=UTC)
    for index in range(8):
        _one_off(
            session,
            owner=owner,
            start=start + timedelta(hours=index),
            title=f"Before membership {index}",
            participant_id=child_member.id,
            tags=("keep",) if index % 2 == 0 else ("drop",),
        )
    equal_start = start + timedelta(days=1, hours=2)
    for index in range(6):
        _one_off(
            session,
            owner=owner,
            start=equal_start if index < 2 else equal_start + timedelta(hours=index),
            title=f"Visible keep {index}",
            participant_id=child_member.id,
            tags=("keep",) if index % 2 == 0 else ("drop",),
        )
    session.commit()

    kwargs = {
        "identity": child_user,
        "range_start": start,
        "range_end": start + timedelta(days=2),
        "person_ids": [child_member.id],
        "tags": ["keep"],
        "limit": 2,
    }
    bounded = read_authorized_range(session, **kwargs)
    monkeypatch.setattr(read_range_module, "plan_bounded_range", lambda *args, **kwargs: None)
    full = read_authorized_range(session, **kwargs)

    assert bounded == full
    assert [row["title"] for row in bounded["occurrences"]] == [
        "Visible keep 0",
        "Visible keep 2",
    ]
    assert bounded["next_cursor"] is not None


def test_cursor_page_conflicts_include_hidden_sources_before_and_after_selection(
    bounded_session,
) -> None:
    session, owner = bounded_session
    second_parent = _second_parent(session, owner)
    owner_member = actor_member(session, owner)
    start = datetime(2037, 3, 1, 8, 30, tzinfo=UTC)
    previous_hidden = _one_off(
        session,
        owner=owner,
        creator=second_parent,
        participant_id=owner_member.id,
        scope="personal",
        start=start,
        duration=timedelta(hours=2),
        title="Hidden previous source",
        tags=("hidden",),
    )
    seed = _one_off(
        session,
        owner=owner,
        participant_id=owner_member.id,
        start=start + timedelta(minutes=30),
        title="Previous visible page",
        tags=("keep",),
    )
    target = _one_off(
        session,
        owner=owner,
        participant_id=owner_member.id,
        start=start + timedelta(hours=1, minutes=30),
        duration=timedelta(hours=1),
        title="Bounded target",
        tags=("keep",),
    )
    next_hidden = _one_off(
        session,
        owner=owner,
        creator=second_parent,
        participant_id=owner_member.id,
        scope="personal",
        start=start + timedelta(hours=1, minutes=45),
        title="Hidden next source",
        tags=("hidden",),
    )
    _one_off(
        session,
        owner=owner,
        participant_id=owner_member.id,
        start=start + timedelta(hours=4),
        title="Later visible page",
        tags=("keep",),
    )
    session.commit()
    bounds = {
        "identity": owner,
        "range_start": start,
        "range_end": start + timedelta(days=1),
        "tags": ["keep"],
        "limit": 1,
    }
    first = read_authorized_range(session, **bounds)
    second = read_authorized_range(session, cursor=first["next_cursor"], **bounds)
    unfiltered = read_authorized_range(
        session,
        identity=owner,
        range_start=start,
        range_end=start + timedelta(days=1),
    )

    assert [row["event_id"] for row in first["occurrences"]] == [seed.id]
    assert [row["event_id"] for row in second["occurrences"]] == [target.id]
    assert second["occurrences"][0]["has_conflict"] is True
    unfiltered_target = next(
        row for row in unfiltered["occurrences"] if row["event_id"] == target.id
    )
    assert unfiltered_target["has_conflict"] is True
    rendered = repr(first["occurrences"] + second["occurrences"])
    assert previous_hidden.id not in rendered
    assert next_hidden.id not in rendered
    assert "Hidden previous source" not in rendered
    assert "Hidden next source" not in rendered


def test_recurrence_override_and_resource_transport_ranges_use_full_fallback(
    bounded_session, monkeypatch
) -> None:
    session, owner = bounded_session
    member = actor_member(session, owner)
    observed_plans = []
    original_plan = read_range_module.plan_bounded_range

    def observed_plan(*args, **kwargs):
        value = original_plan(*args, **kwargs)
        observed_plans.append(value)
        return value

    monkeypatch.setattr(read_range_module, "plan_bounded_range", observed_plan)

    recurrence_start = datetime(2038, 4, 1, 9, tzinfo=UTC)
    root = _one_off(
        session,
        owner=owner,
        start=recurrence_start,
        title="Recurring root",
        duration=timedelta(hours=1),
    )
    root.recurrence_json = json.dumps(
        {"frequency": "daily", "interval": 1, "end": {"kind": "after_count", "count": 2}}
    )
    moved = _one_off(
        session,
        owner=owner,
        start=recurrence_start + timedelta(days=1, hours=3),
        title="Moved occurrence",
        duration=timedelta(minutes=30),
    )
    moved.series_parent_id = root.id
    session.add(
        CalendarRecurrenceException(
            event_id=root.id,
            household_id=owner.household_id,
            original_occurrence_key="2038-04-02T09:00",
            action="override",
            override_event_id=moved.id,
        )
    )
    for index in range(3):
        _one_off(
            session,
            owner=owner,
            start=recurrence_start + timedelta(hours=4 + index),
            title=f"Recurrence filler {index}",
        )
    session.commit()
    recurrence_page = read_authorized_range(
        session,
        identity=owner,
        range_start=recurrence_start,
        range_end=recurrence_start + timedelta(days=3),
        limit=1,
    )
    assert observed_plans[-1] is None
    assert recurrence_page["occurrences"][0]["event_id"] == root.id

    resource_start = datetime(2039, 5, 1, 9, tzinfo=UTC)
    car = CalendarResource(
        household_id=owner.household_id,
        name="Bounded fallback car",
        kind="vehicle",
        active=True,
    )
    session.add(car)
    session.flush()
    reserved = _one_off(
        session,
        owner=owner,
        start=resource_start,
        title="Reserved and driven",
        duration=timedelta(hours=1),
    )
    session.add_all(
        (
            CalendarEventResource(
                event_id=reserved.id,
                household_id=owner.household_id,
                resource_id=car.id,
                start_local="2039-05-01T09:00",
                end_local="2039-05-01T10:00",
                timezone="UTC",
            ),
            CalendarEventTransportLeg(
                event_id=reserved.id,
                household_id=owner.household_id,
                driver_member_id=member.id,
                kind="dropoff",
                start_local="2039-05-01T08:30",
                end_local="2039-05-01T09:00",
                timezone="UTC",
                resource_ids_json=json.dumps([car.id]),
            ),
        )
    )
    for index in range(3):
        _one_off(
            session,
            owner=owner,
            start=resource_start + timedelta(hours=2 + index),
            title=f"Resource filler {index}",
        )
    session.commit()
    resource_page = read_authorized_range(
        session,
        identity=owner,
        range_start=resource_start - timedelta(hours=1),
        range_end=resource_start + timedelta(days=1),
        limit=1,
    )
    assert observed_plans[-1] is None
    assert resource_page["occurrences"][0]["event_id"] == reserved.id


def test_dense_slice_falls_back_at_bounded_coverage_cap(
    bounded_session, monkeypatch
) -> None:
    session, owner = bounded_session
    start = datetime(2040, 6, 1, 9, tzinfo=UTC)
    for index in range(MAX_BOUNDED_ROOTS + 1):
        _one_off(
            session,
            owner=owner,
            start=start,
            title=f"Dense tie {index:04d}",
            duration=timedelta(hours=1),
        )
    session.commit()
    observed_plans = []
    original_plan = read_range_module.plan_bounded_range

    def observed_plan(*args, **kwargs):
        value = original_plan(*args, **kwargs)
        observed_plans.append(value)
        return value

    monkeypatch.setattr(read_range_module, "plan_bounded_range", observed_plan)
    result = read_authorized_range(
        session,
        identity=owner,
        range_start=start - timedelta(hours=1),
        range_end=start + timedelta(days=1),
        limit=500,
    )

    assert observed_plans == [None]
    assert len(result["occurrences"]) == 500
    assert result["next_cursor"] is not None


def test_more_than_ten_thousand_roots_fails_before_projection(
    bounded_session, monkeypatch
) -> None:
    session, owner = bounded_session
    member = actor_member(session, owner)
    start = datetime(2041, 7, 1, tzinfo=UTC)
    rows = []
    for index in range(10_001):
        event_start = start + timedelta(seconds=index)
        event_end = event_start + timedelta(minutes=1)
        rows.append(
            {
                "household_id": owner.household_id,
                "created_by_member_id": member.id,
                "organizer_member_id": member.id,
                "scope": "family",
                "title": f"Coverage root {index:05d}",
                "status": "confirmed",
                "busy_mode": "busy",
                "all_day": False,
                "start_local": event_start.replace(tzinfo=None).isoformat(timespec="minutes"),
                "end_local": event_end.replace(tzinfo=None).isoformat(timespec="minutes"),
                "timezone": "UTC",
                "start_utc": event_start,
                "end_utc": event_end,
                "tags_json": "[]",
                "reminder_rules_json": "[]",
                "screen_mode": "hidden",
            }
        )
    session.execute(insert(CalendarEvent), rows)
    session.commit()
    projected_rows = 0
    original = read_projection._event_from_row

    def counted(row):
        nonlocal projected_rows
        projected_rows += 1
        return original(row)

    monkeypatch.setattr(read_projection, "_event_from_row", counted)
    statement_kinds: list[str] = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statement_kinds.append(statement.lstrip().split(None, 1)[0].upper())

    sqlalchemy_event.listen(session.bind, "before_cursor_execute", capture)
    try:
        with pytest.raises(CalendarError) as raised:
            read_authorized_range(
                session,
                identity=owner,
                range_start=start,
                range_end=start + timedelta(days=1),
                limit=500,
            )
    finally:
        sqlalchemy_event.remove(session.bind, "before_cursor_execute", capture)

    assert raised.value.code == "page_incomplete"
    assert projected_rows == 0
    assert not {"INSERT", "UPDATE", "DELETE"}.intersection(statement_kinds)


def test_bounded_projection_uses_one_sqlite_read_snapshot(bounded_session) -> None:
    session, owner = bounded_session
    member = actor_member(session, owner)
    start = datetime(2042, 8, 1, 10, tzinfo=UTC)
    existing = []
    for index in range(4):
        existing.append(
            _one_off(
                session,
                owner=owner,
                start=start + timedelta(hours=index),
                title=f"Snapshot existing {index}",
            )
        )
    session.commit()
    primary_connection = session.connection()
    inserted = False

    def insert_after_snapshot(conn, _cursor, statement, _params, _context, _many):
        nonlocal inserted
        if (
            inserted
            or conn is not primary_connection
            or not statement.lstrip().upper().startswith("SELECT")
            or not conn.connection.driver_connection.in_transaction
        ):
            return
        inserted = True
        concurrent_start = start - timedelta(hours=1)
        factory = get_session_factory(get_settings().database_url)
        with factory() as writer:
            writer.execute(
                insert(CalendarEvent),
                [
                    {
                        "household_id": owner.household_id,
                        "created_by_member_id": member.id,
                        "organizer_member_id": member.id,
                        "scope": "family",
                        "title": "Concurrent earlier event",
                        "status": "confirmed",
                        "busy_mode": "busy",
                        "all_day": False,
                        "start_local": "2042-08-01T09:00",
                        "end_local": "2042-08-01T09:20",
                        "timezone": "UTC",
                        "start_utc": concurrent_start,
                        "end_utc": concurrent_start + timedelta(minutes=20),
                        "tags_json": "[]",
                        "reminder_rules_json": "[]",
                        "screen_mode": "hidden",
                    }
                ],
            )
            writer.commit()

    sqlalchemy_event.listen(session.bind, "after_cursor_execute", insert_after_snapshot)
    try:
        current = read_authorized_range(
            session,
            identity=owner,
            range_start=start - timedelta(hours=2),
            range_end=start + timedelta(days=1),
            limit=1,
        )
    finally:
        sqlalchemy_event.remove(
            session.bind, "after_cursor_execute", insert_after_snapshot
        )

    assert inserted is True
    assert [row["event_id"] for row in current["occurrences"]] == [existing[0].id]
    session.rollback()
    refreshed = read_authorized_range(
        session,
        identity=owner,
        range_start=start - timedelta(hours=2),
        range_end=start + timedelta(days=1),
        limit=1,
    )
    assert [row["title"] for row in refreshed["occurrences"]] == [
        "Concurrent earlier event"
    ]
