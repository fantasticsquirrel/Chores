from __future__ import annotations

from collections import Counter
from datetime import UTC, date, datetime, timedelta
import json

import pytest
from sqlalchemy import delete, event as sqlalchemy_event, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
    CalendarEventTransportLeg,
    CalendarMemberWindow,
    CalendarRecurrenceException,
)
from app.models.enums import UserRole
from app.services.calendar.access import actor_member, sync_household_members
from app.services.calendar.read import fetch_household_occurrences, read_authorized_range
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def range_session(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'range-batching.db'}")
    monkeypatch.setenv("SECRET_KEY", "b" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Batch home", timezone="UTC")
        child = Child(household_id=household.id, name="Reader", active=True)
        session.add(child)
        session.flush()
        child_user = User(
            household_id=household.id,
            email="range-batching-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        session.add(child_user)
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session, household_id=household.id, module_key="calendar", enabled=True
        )
        sync_household_members(session, household_id=household.id)
        session.commit()
        yield session, child_user


def _selected_event(session, child_user: User) -> CalendarEvent:
    owner = session.get(User, 1)
    assert owner is not None
    owner_member = actor_member(session, owner)
    child_member = actor_member(session, child_user)
    start = datetime(2030, 1, 7, 9, tzinfo=UTC)
    row = CalendarEvent(
        household_id=child_user.household_id,
        created_by_member_id=owner_member.id,
        organizer_member_id=owner_member.id,
        scope="selected",
        title="Visible synthetic event",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2030-01-07T09:00",
        end_local="2030-01-07T10:00",
        timezone="UTC",
        start_utc=start,
        end_utc=start + timedelta(hours=1),
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    session.add(row)
    session.flush()
    session.add_all(
        (
            CalendarEventGrant(
                event_id=row.id,
                member_id=child_member.id,
                household_id=row.household_id,
                permission="view",
            ),
            CalendarEventParticipant(
                event_id=row.id,
                member_id=owner_member.id,
                household_id=row.household_id,
                role="required",
                response="going",
            ),
        )
    )
    session.commit()
    return row


def test_range_reuses_one_request_projection_and_observes_grant_revocation(
    range_session,
) -> None:
    session, child_user = range_session
    event = _selected_event(session, child_user)
    statement_kinds: Counter[str] = Counter()
    table_reads: Counter[str] = Counter()
    wide_event_reads = 0
    watched_tables = (
        "calendar_events",
        "calendar_event_grants",
        "calendar_event_participants",
        "calendar_event_resources",
        "calendar_event_transport_legs",
    )

    def capture(_conn, _cursor, statement, _params, _context, _many):
        nonlocal wide_event_reads
        kind = statement.lstrip().split(None, 1)[0].upper()
        statement_kinds[kind] += 1
        if kind == "SELECT":
            normalized = statement.casefold()
            if "calendar_events.private_notes" in normalized:
                wide_event_reads += 1
            for table in watched_tables:
                if f"from {table}" in normalized:
                    table_reads[table] += 1

    sqlalchemy_event.listen(session.bind, "before_cursor_execute", capture)
    try:
        visible = read_authorized_range(
            session,
            identity=child_user,
            range_start=datetime(2030, 1, 7, tzinfo=UTC),
            range_end=datetime(2030, 1, 8, tzinfo=UTC),
        )
    finally:
        sqlalchemy_event.remove(session.bind, "before_cursor_execute", capture)

    assert [row["event_id"] for row in visible["occurrences"]] == [event.id]
    assert not ({"INSERT", "UPDATE", "DELETE"} & statement_kinds.keys())
    assert wide_event_reads <= 1
    assert all(table_reads[table] <= 1 for table in watched_tables[1:])

    session.execute(
        delete(CalendarEventGrant).where(CalendarEventGrant.event_id == event.id)
    )
    session.commit()
    hidden = read_authorized_range(
        session,
        identity=child_user,
        range_start=datetime(2030, 1, 7, tzinfo=UTC),
        range_end=datetime(2030, 1, 8, tzinfo=UTC),
    )
    assert hidden == {"occurrences": [], "next_cursor": None}


def test_range_projection_preserves_recurrence_exceptions_declines_and_drivers(
    range_session,
) -> None:
    session, child_user = range_session
    owner = session.get(User, 1)
    assert owner is not None
    owner_member = actor_member(session, owner)
    child_member = actor_member(session, child_user)
    start = datetime(2030, 1, 7, 9, tzinfo=UTC)
    root = CalendarEvent(
        household_id=child_user.household_id,
        created_by_member_id=owner_member.id,
        organizer_member_id=owner_member.id,
        scope="family",
        title="Daily plan",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2030-01-07T09:00",
        end_local="2030-01-07T10:00",
        timezone="UTC",
        start_utc=start,
        end_utc=start + timedelta(hours=1),
        recurrence_json=json.dumps(
            {
                "frequency": "daily",
                "interval": 1,
                "weekdays": [],
                "month_days": [],
                "months": [],
                "end": {"kind": "after_count", "count": 3},
                "nonexistent_time": "skip",
                "ambiguous_time": "earlier",
                "short_month": "skip",
                "leap_day": "leap_years_only",
                "excluded_dates": [],
                "additional_dates": [],
            }
        ),
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    moved = CalendarEvent(
        household_id=child_user.household_id,
        created_by_member_id=owner_member.id,
        organizer_member_id=owner_member.id,
        scope="family",
        title="Moved plan",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2030-01-10T12:00",
        end_local="2030-01-10T13:00",
        timezone="UTC",
        start_utc=datetime(2030, 1, 10, 12, tzinfo=UTC),
        end_utc=datetime(2030, 1, 10, 13, tzinfo=UTC),
        series_parent_id=root.id,
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    session.add_all((root, moved))
    session.flush()
    session.add_all(
        (
            CalendarEventParticipant(
                event_id=root.id,
                member_id=child_member.id,
                household_id=root.household_id,
                role="required",
                response="declined",
            ),
            CalendarEventTransportLeg(
                event_id=root.id,
                household_id=root.household_id,
                driver_member_id=owner_member.id,
                kind="dropoff",
                start_local="2030-01-07T08:30",
                end_local="2030-01-07T09:00",
                timezone="UTC",
                resource_ids_json="[]",
            ),
            CalendarRecurrenceException(
                event_id=root.id,
                household_id=root.household_id,
                original_occurrence_key="2030-01-08T09:00",
                action="cancel",
            ),
            CalendarRecurrenceException(
                event_id=root.id,
                household_id=root.household_id,
                original_occurrence_key="2030-01-09T09:00",
                action="override",
                override_event_id=moved.id,
            ),
        )
    )
    session.commit()

    internal = fetch_household_occurrences(
        session,
        household_id=root.household_id,
        range_start=datetime(2030, 1, 7, tzinfo=UTC),
        range_end=datetime(2030, 1, 12, tzinfo=UTC),
    )
    assert [row.original_occurrence_key for row in internal] == [
        "2030-01-07T09:00",
        "2030-01-09T09:00",
    ]
    assert internal[0].person_ids == ()
    assert internal[0].participant_ids == (child_member.id,)

    page = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2030, 1, 7, tzinfo=UTC),
        range_end=datetime(2030, 1, 12, tzinfo=UTC),
    )["occurrences"]
    assert [(row["title"], row["original_occurrence_key"]) for row in page] == [
        ("Daily plan", "2030-01-07T09:00"),
        ("Moved plan", "2030-01-09T09:00"),
    ]
    assert page[0]["driver_member_ids"] == (owner_member.id,)


def test_range_projection_honors_membership_windows_and_half_open_utc_bounds(
    range_session,
) -> None:
    session, child_user = range_session
    owner = session.get(User, 1)
    assert owner is not None
    owner_member = actor_member(session, owner)
    child_member = actor_member(session, child_user)
    window = session.scalar(
        select(CalendarMemberWindow).where(
            CalendarMemberWindow.member_id == child_member.id,
            CalendarMemberWindow.active_until.is_(None),
        )
    )
    assert window is not None
    window.active_from = date(2030, 1, 8)

    def family_event(title: str, start: datetime) -> CalendarEvent:
        return CalendarEvent(
            household_id=child_user.household_id,
            created_by_member_id=owner_member.id,
            organizer_member_id=owner_member.id,
            scope="family",
            title=title,
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
            end_local=(start + timedelta(hours=1))
            .replace(tzinfo=None)
            .isoformat(timespec="minutes"),
            timezone="UTC",
            start_utc=start,
            end_utc=start + timedelta(hours=1),
            tags_json="[]",
            reminder_rules_json="[]",
            screen_mode="hidden",
        )

    session.add_all(
        (
            family_event("Ends at lower bound", datetime(2030, 1, 6, 23, tzinfo=UTC)),
            family_event("Before joining", datetime(2030, 1, 7, 9, tzinfo=UTC)),
            family_event("After joining", datetime(2030, 1, 8, 9, tzinfo=UTC)),
            family_event("Starts at upper bound", datetime(2030, 1, 9, tzinfo=UTC)),
        )
    )
    session.commit()

    result = read_authorized_range(
        session,
        identity=child_user,
        range_start=datetime(2030, 1, 7, tzinfo=UTC),
        range_end=datetime(2030, 1, 9, tzinfo=UTC),
    )
    assert [row["title"] for row in result["occurrences"]] == ["After joining"]

    window.active_from = date(2030, 1, 7)
    session.commit()
    refreshed = read_authorized_range(
        session,
        identity=child_user,
        range_start=datetime(2030, 1, 7, tzinfo=UTC),
        range_end=datetime(2030, 1, 9, tzinfo=UTC),
    )
    assert [row["title"] for row in refreshed["occurrences"]] == [
        "Before joining",
        "After joining",
    ]
