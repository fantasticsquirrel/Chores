from __future__ import annotations

from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, event as sqlalchemy_event, select
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import CalendarEvent, CalendarMember, CalendarMemberWindow
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.modules import HouseholdModuleAccess
from app.services.calendar.access import CalendarError, can_view_event
from app.services.calendar.alerts import reminder_event_users
from app.services.calendar.members import actor_member, sync_household_members
from app.services.calendar.read import read_authorized_range
from app.services.calendar.source_options import _selected_children
from app.services.modules import ModuleService

_ = ALL_MODELS


@pytest.fixture
def session(tmp_path: Path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'calendar-membership-days.db'}", future=True
    )
    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False, expire_on_commit=False) as value:
        yield value
    engine.dispose()


def _seed_owner(
    session: Session,
    *,
    timezone: str,
    created_at: datetime,
    active: bool = True,
) -> tuple[Household, User]:
    household = Household(
        id=1,
        name="Membership day home",
        timezone=timezone,
        owner_user_id=1,
    )
    owner = User(
        id=1,
        household_id=1,
        email="owner@example.test",
        password_hash="unused",
        role=UserRole.PARENT_ADMIN,
        active=active,
        created_at=created_at,
    )
    session.add(household)
    session.flush()
    session.add(owner)
    session.flush()
    ModuleService().ensure_catalog(session)
    session.add(
        HouseholdModuleAccess(
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
    )
    session.flush()
    session.refresh(owner)
    return household, owner


def _family_event(
    session: Session,
    *,
    member: CalendarMember,
    title: str,
    start: datetime,
    event_timezone: str,
) -> CalendarEvent:
    zone = ZoneInfo(event_timezone)
    local_start = start.astimezone(zone).replace(tzinfo=None)
    local_end = (start + timedelta(hours=1)).astimezone(zone).replace(tzinfo=None)
    event = CalendarEvent(
        household_id=member.household_id,
        created_by_member_id=member.id,
        organizer_member_id=member.id,
        scope="family",
        title=title,
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local=local_start.isoformat(timespec="minutes"),
        end_local=local_end.isoformat(timespec="minutes"),
        timezone=event_timezone,
        start_utc=start,
        end_utc=start + timedelta(hours=1),
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    session.add(event)
    session.flush()
    return event


@pytest.mark.parametrize(
    ("timezone", "created_at", "expected"),
    (
        (
            "America/Chicago",
            datetime(2026, 12, 19, 1, 30, tzinfo=UTC),
            date(2026, 12, 18),
        ),
        (
            "Asia/Tokyo",
            datetime(2026, 12, 18, 23, 30, tzinfo=UTC),
            date(2026, 12, 19),
        ),
        (
            "America/Chicago",
            datetime(2026, 11, 1, 6, 30, tzinfo=UTC),
            date(2026, 11, 1),
        ),
        (
            "America/Chicago",
            datetime(2026, 11, 1, 7, 30, tzinfo=UTC),
            date(2026, 11, 1),
        ),
    ),
)
def test_initial_sync_uses_household_day_for_persisted_naive_utc_identity(
    session: Session,
    timezone: str,
    created_at: datetime,
    expected: date,
) -> None:
    _, owner = _seed_owner(
        session, timezone=timezone, created_at=created_at
    )

    member = next(
        item
        for item in sync_household_members(session, household_id=owner.household_id)
        if item.user_id == owner.id
    )
    window = session.scalar(
        select(CalendarMemberWindow).where(
            CalendarMemberWindow.member_id == member.id
        )
    )

    assert owner.created_at.tzinfo is None
    assert member.active_from == expected
    assert window is not None
    assert window.active_from == expected


def test_precreated_member_uses_linked_identity_day_for_reminder_authorization(
    session: Session,
) -> None:
    _, owner = _seed_owner(
        session,
        timezone="America/Chicago",
        created_at=datetime(2026, 1, 1, 1, 30, tzinfo=UTC),
    )
    member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111",
        household_id=owner.household_id,
        kind="parent",
        user_id=owner.id,
        display_name="Owner",
        accent="#123456",
    )
    session.add(member)
    session.flush()
    event = _family_event(
        session,
        member=member,
        title="Known historical plan",
        start=datetime(2026, 12, 18, 15, tzinfo=UTC),
        event_timezone="America/Chicago",
    )

    assert [user.id for user in reminder_event_users(session, event)] == [owner.id]
    assert member.active_from == date(2025, 12, 31)
    window = session.scalar(
        select(CalendarMemberWindow).where(
            CalendarMemberWindow.member_id == member.id
        )
    )
    assert window is not None
    assert window.active_from == date(2025, 12, 31)


def test_detail_and_filtered_range_use_household_day_not_event_zone(
    session: Session,
) -> None:
    _, owner = _seed_owner(
        session,
        timezone="America/Chicago",
        created_at=datetime(2026, 12, 18, 6, 30, tzinfo=UTC),
    )
    member = next(
        item
        for item in sync_household_members(session, household_id=owner.household_id)
        if item.user_id == owner.id
    )
    window = session.scalar(
        select(CalendarMemberWindow).where(
            CalendarMemberWindow.member_id == member.id
        )
    )
    assert window is not None
    window.active_until = date(2026, 12, 19)
    prior = _family_event(
        session,
        member=member,
        title="Before joining",
        start=datetime(2026, 12, 18, 1, tzinfo=UTC),
        event_timezone="Asia/Tokyo",
    )
    near_midnight = _family_event(
        session,
        member=member,
        title="Chicago evening while travelling",
        start=datetime(2026, 12, 19, 1, tzinfo=UTC),
        event_timezone="Asia/Tokyo",
    )
    after_window = _family_event(
        session,
        member=member,
        title="After removal",
        start=datetime(2026, 12, 19, 7, tzinfo=UTC),
        event_timezone="America/Los_Angeles",
    )
    session.flush()

    assert not can_view_event(
        session,
        event=prior,
        actor=owner,
        module_access=(True, True),
    )
    assert can_view_event(
        session,
        event=near_midnight,
        actor=owner,
        module_access=(True, True),
    )
    assert not can_view_event(
        session,
        event=after_window,
        actor=owner,
        module_access=(True, True),
    )
    earlier = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2026, 12, 18, tzinfo=UTC),
        range_end=datetime(2026, 12, 18, 3, tzinfo=UTC),
        query="before joining",
    )
    later = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2026, 12, 19, tzinfo=UTC),
        range_end=datetime(2026, 12, 19, 3, tzinfo=UTC),
        query="chicago evening",
    )

    assert earlier == {"occurrences": [], "next_cursor": None}
    assert [item["event_id"] for item in later["occurrences"]] == [
        near_midnight.id
    ]


def test_reactivation_preserves_prior_days_and_keeps_gap_closed(
    session: Session,
) -> None:
    _, owner = _seed_owner(
        session,
        timezone="UTC",
        created_at=datetime(2026, 12, 1, 10, tzinfo=UTC),
    )
    member = next(
        item
        for item in sync_household_members(
            session,
            household_id=owner.household_id,
            now=datetime(2026, 12, 1, 12, tzinfo=UTC),
        )
        if item.user_id == owner.id
    )
    owner.active = False
    sync_household_members(
        session,
        household_id=owner.household_id,
        now=datetime(2026, 12, 5, 12, tzinfo=UTC),
    )
    with pytest.raises(CalendarError) as disabled:
        actor_member(session, owner)
    assert disabled.value.code == "not_found"

    owner.active = True
    sync_household_members(
        session,
        household_id=owner.household_id,
        now=datetime(2026, 12, 7, 12, tzinfo=UTC),
    )
    events = {
        day: _family_event(
            session,
            member=member,
            title=f"Plan {day}",
            start=datetime(2026, 12, day, 9, tzinfo=UTC),
            event_timezone="UTC",
        )
        for day in (4, 5, 7)
    }
    windows = list(
        session.scalars(
            select(CalendarMemberWindow)
            .where(CalendarMemberWindow.member_id == member.id)
            .order_by(CalendarMemberWindow.active_from)
        )
    )

    assert [(row.active_from, row.active_until) for row in windows] == [
        (date(2026, 12, 1), date(2026, 12, 5)),
        (date(2026, 12, 7), None),
    ]
    assert member.active_from == date(2026, 12, 7)
    assert can_view_event(
        session, event=events[4], actor=owner, module_access=(True, True)
    )
    assert not can_view_event(
        session, event=events[5], actor=owner, module_access=(True, True)
    )
    assert can_view_event(
        session, event=events[7], actor=owner, module_access=(True, True)
    )


def test_unchanged_read_is_write_free_and_sync_query_count_is_bounded(
    session: Session,
) -> None:
    _, owner = _seed_owner(
        session,
        timezone="America/Chicago",
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    session.add_all(
        Child(
            household_id=owner.household_id,
            name=f"Child {index}",
            active=True,
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )
        for index in range(20)
    )
    session.flush()
    statements: Counter[str] = Counter()

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statements[statement.lstrip().split(None, 1)[0].upper()] += 1

    sqlalchemy_event.listen(session.bind, "before_cursor_execute", capture)
    try:
        members = sync_household_members(
            session,
            household_id=owner.household_id,
            now=datetime(2026, 12, 18, 12, tzinfo=UTC),
        )
    finally:
        sqlalchemy_event.remove(session.bind, "before_cursor_execute", capture)
    assert statements["SELECT"] == 5

    owner_member = next(item for item in members if item.user_id == owner.id)
    event = _family_event(
        session,
        member=owner_member,
        title="Read only",
        start=datetime(2026, 12, 18, 18, tzinfo=UTC),
        event_timezone="Europe/Berlin",
    )
    session.commit()
    before_windows = len(list(session.scalars(select(CalendarMemberWindow.id))))
    statements.clear()
    sqlalchemy_event.listen(session.bind, "before_cursor_execute", capture)
    try:
        assert can_view_event(
            session,
            event=event,
            actor=owner,
            module_access=(True, True),
        )
        session.flush()
    finally:
        sqlalchemy_event.remove(session.bind, "before_cursor_execute", capture)

    assert not ({"INSERT", "UPDATE", "DELETE"} & statements.keys())
    assert len(list(session.scalars(select(CalendarMemberWindow.id)))) == before_windows


def test_source_selection_uses_household_day_and_invalid_zone_fails_closed(
    session: Session,
) -> None:
    _, owner = _seed_owner(
        session,
        timezone="America/Chicago",
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    child = Child(
        household_id=owner.household_id,
        name="Later child",
        active=True,
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    session.add(child)
    session.flush()
    member = next(
        item
        for item in sync_household_members(
            session,
            household_id=owner.household_id,
            now=datetime(2026, 12, 18, 12, tzinfo=UTC),
        )
        if item.child_id == child.id
    )
    member.active_from = date(2026, 12, 19)
    window = session.scalar(
        select(CalendarMemberWindow).where(
            CalendarMemberWindow.member_id == member.id
        )
    )
    assert window is not None
    window.active_from = date(2026, 12, 19)
    session.flush()

    with pytest.raises(HTTPException) as before_join:
        _selected_children(
            session,
            household_id=owner.household_id,
            member_ids=[member.id],
            now=datetime(2026, 12, 19, 1, tzinfo=UTC),
        )
    assert before_join.value.status_code == 404
    assert _selected_children(
        session,
        household_id=owner.household_id,
        member_ids=[member.id],
        now=datetime(2026, 12, 19, 12, tzinfo=UTC),
    ) == [child.id]

    household = session.get(Household, owner.household_id)
    assert household is not None
    household.timezone = "Not/A_Real_Zone"
    session.flush()
    session.info["calendar_membership_zones"].clear()
    with pytest.raises(CalendarError) as invalid:
        sync_household_members(
            session,
            household_id=owner.household_id,
            now=datetime(2026, 12, 19, 12, tzinfo=UTC),
        )
    assert invalid.value.code == "service_unavailable"
