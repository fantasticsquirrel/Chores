from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import json
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from sqlalchemy import event as sqlalchemy_event

from app.config import Settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.enums import UserRole
from app.models.modules import HouseholdModuleAccess
from app.services.calendar.layers import pack_links
from app.services.calendar.read import pack_occurrence, read_authorized_range
from app.services.calendar.read_occurrences import fetch_household_occurrences
from app.services.calendar.school_backrefs import occurrence_household_days
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


def _settings(path: Path) -> Settings:
    return Settings(
        app_env="test",
        database_url=f"sqlite:///{path}",
        secret_key="s" * 32,
        log_level="INFO",
        session_cookie_secure=False,
    )


@pytest.fixture
def school_session(tmp_path: Path):
    settings = _settings(tmp_path / "school-occurrences.db")
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="School occurrence home", timezone="America/Chicago"
        )
        parent = session.get(User, household.owner_user_id)
        assert parent is not None
        parent.role = UserRole.PARENT_ADMIN
        child_one = Child(household_id=household.id, name="Avery", active=True)
        child_two = Child(household_id=household.id, name="Blake", active=True)
        session.add_all((child_one, child_two))
        session.flush()
        parent_member = _member(
            household.id, user_id=parent.id, name="Parent", active_from=date(2025, 1, 1)
        )
        child_one_member = _member(
            household.id,
            child_id=child_one.id,
            name=child_one.name,
            active_from=date(2025, 1, 1),
        )
        child_two_member = _member(
            household.id,
            child_id=child_two.id,
            name=child_two.name,
            active_from=date(2025, 1, 1),
        )
        session.add_all((parent_member, child_one_member, child_two_member))
        modules = ModuleService()
        modules.ensure_catalog(session)
        session.add(
            HouseholdModuleAccess(
                household_id=household.id, module_key="calendar", enabled=True
            )
        )
        session.commit()
        yield {
            "session": session,
            "household_id": household.id,
            "parent": parent,
            "parent_member": parent_member,
            "children": (child_one, child_two),
            "child_members": (child_one_member, child_two_member),
        }


def _member(
    household_id: int,
    *,
    name: str,
    active_from: date,
    child_id: int | None = None,
    user_id: int | None = None,
) -> CalendarMember:
    return CalendarMember(
        id=str(uuid4()),
        household_id=household_id,
        kind="child" if child_id is not None else "parent",
        child_id=child_id,
        user_id=user_id,
        display_name=name,
        accent="#3569a8",
        active_from=active_from,
    )


def _daily(count: int) -> str:
    return json.dumps(
        {
            "frequency": "daily",
            "interval": 1,
            "end": {"kind": "after_count", "count": count},
        }
    )


def _school_event(
    school_session,
    *,
    title: str,
    start_local: str,
    end_local: str,
    timezone: str = "UTC",
    recurrence_json: str | None = None,
    all_day: bool = False,
    status: str = "confirmed",
    student_indexes: tuple[int, ...] = (0, 1),
) -> CalendarEvent:
    zone = ZoneInfo(timezone)
    start_value = datetime.fromisoformat(start_local)
    end_value = datetime.fromisoformat(end_local)
    if all_day:
        start_value = datetime.combine(date.fromisoformat(start_local), datetime.min.time())
        end_value = datetime.combine(date.fromisoformat(end_local), datetime.min.time())
    members = school_session["child_members"]
    event = CalendarEvent(
        household_id=school_session["household_id"],
        created_by_member_id=school_session["parent_member"].id,
        organizer_member_id=school_session["parent_member"].id,
        scope="family",
        title=title,
        status=status,
        busy_mode="busy",
        all_day=all_day,
        start_local=start_local,
        end_local=end_local,
        timezone=timezone,
        start_utc=start_value.replace(tzinfo=zone).astimezone(UTC),
        end_utc=end_value.replace(tzinfo=zone).astimezone(UTC),
        recurrence_json=recurrence_json,
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
        school_link_json=json.dumps(
            {
                "student_member_ids": [members[index].id for index in student_indexes],
                "subject_ids": [],
                "attendance_backrefs": [
                    {
                        "child_id": "999999",
                        "date": "1999-01-01",
                        "href": "/untrusted",
                        "can_view": True,
                        "can_edit": True,
                    }
                ],
            }
        ),
    )
    session = school_session["session"]
    session.add(event)
    session.flush()
    session.add_all(
        CalendarEventParticipant(
            event_id=event.id,
            household_id=event.household_id,
            member_id=members[index].id,
            role="required",
            response="needs_action",
        )
        for index in student_indexes
    )
    session.flush()
    return event


def _backref_dates(item: dict) -> list[tuple[str, str]]:
    return [
        (backref["child_id"], backref["date"])
        for backref in item["school_link"]["attendance_backrefs"]
    ]


@pytest.mark.parametrize(
    ("household_timezone", "start_utc", "end_utc", "expected_day"),
    [
        (
            "America/Chicago",
            datetime(2026, 11, 1, 6, 45),
            datetime(2026, 11, 1, 7, 15),
            date(2026, 11, 1),
        ),
        (
            "Europe/Berlin",
            datetime(2026, 10, 25, 0, 50),
            datetime(2026, 10, 25, 1, 10),
            date(2026, 10, 25),
        ),
        (
            "America/Chicago",
            datetime(2026, 11, 1, 6, 15),
            datetime(2026, 11, 1, 7, 15),
            date(2026, 11, 1),
        ),
    ],
)
def test_household_days_accept_positive_elapsed_time_through_repeated_hour(
    household_timezone: str,
    start_utc: datetime,
    end_utc: datetime,
    expected_day: date,
) -> None:
    assert occurrence_household_days(
        start_utc=start_utc,
        end_utc=end_utc,
        household_zone=ZoneInfo(household_timezone),
    ) == (expected_day,)


@pytest.mark.parametrize(
    ("start_utc", "end_utc"),
    [
        (datetime(2026, 11, 1, 7, 15), datetime(2026, 11, 1, 6, 45)),
        (datetime(2026, 11, 1, 6, 45), datetime(2026, 11, 1, 6, 45)),
    ],
)
def test_household_days_reject_non_positive_true_interval(
    start_utc: datetime, end_utc: datetime
) -> None:
    with pytest.raises(HTTPException) as exc_info:
        occurrence_household_days(
            start_utc=start_utc,
            end_utc=end_utc,
            household_zone=ZoneInfo("America/Chicago"),
        )

    assert exc_info.value.status_code == 503
    assert exc_info.value.detail == "Stored Calendar school link interval is invalid."


def test_range_rebuilds_school_backrefs_across_repeated_hour(school_session) -> None:
    event = _school_event(
        school_session,
        title="Repeated-hour lesson",
        start_local="2026-11-01T06:45",
        end_local="2026-11-01T07:15",
        timezone="UTC",
        student_indexes=(0,),
    )
    session = school_session["session"]
    session.commit()

    rows = read_authorized_range(
        session,
        identity=school_session["parent"],
        range_start=datetime(2026, 11, 1, 6, tzinfo=UTC),
        range_end=datetime(2026, 11, 1, 8, tzinfo=UTC),
        homeschool_only=True,
    )["occurrences"]

    child_id = str(school_session["children"][0].id)
    assert [row["event_id"] for row in rows] == [event.id]
    assert _backref_dates(rows[0]) == [(child_id, "2026-11-01")]


def test_range_rebuilds_school_backrefs_for_each_dst_occurrence(school_session) -> None:
    event = _school_event(
        school_session,
        title="DST lessons",
        start_local="2030-03-08T23:30",
        end_local="2030-03-09T00:30",
        timezone="America/Chicago",
        recurrence_json=_daily(4),
        student_indexes=(0,),
    )
    session = school_session["session"]
    session.commit()

    result = read_authorized_range(
        session,
        identity=school_session["parent"],
        range_start=datetime(2030, 3, 8, tzinfo=UTC),
        range_end=datetime(2030, 3, 13, tzinfo=UTC),
        homeschool_only=True,
    )

    assert [row["event_id"] for row in result["occurrences"]] == [event.id] * 4
    child_id = str(school_session["children"][0].id)
    assert [_backref_dates(row) for row in result["occurrences"]] == [
        [(child_id, "2030-03-08"), (child_id, "2030-03-09")],
        [(child_id, "2030-03-09"), (child_id, "2030-03-10")],
        [(child_id, "2030-03-10"), (child_id, "2030-03-11")],
        [(child_id, "2030-03-11"), (child_id, "2030-03-12")],
    ]
    assert all(
        "1999-01-01" not in {date_value for _, date_value in _backref_dates(row)}
        for row in result["occurrences"]
    )


def test_moved_and_cancelled_occurrences_use_only_effective_household_days(
    school_session,
) -> None:
    root = _school_event(
        school_session,
        title="Recurring lessons",
        start_local="2030-04-01T10:00",
        end_local="2030-04-01T11:00",
        recurrence_json=_daily(3),
        student_indexes=(0,),
    )
    moved = _school_event(
        school_session,
        title="Moved lesson",
        start_local="2030-04-10T04:30",
        end_local="2030-04-10T05:00",
        timezone="UTC",
        student_indexes=(0,),
    )
    moved.series_parent_id = root.id
    cancelled = _school_event(
        school_session,
        title="Cancelled lesson",
        start_local="2030-04-05T10:00",
        end_local="2030-04-05T11:00",
        status="cancelled",
        student_indexes=(0,),
    )
    session = school_session["session"]
    session.add_all(
        (
            CalendarRecurrenceException(
                event_id=root.id,
                household_id=root.household_id,
                original_occurrence_key="2030-04-02T10:00",
                action="cancel",
            ),
            CalendarRecurrenceException(
                event_id=root.id,
                household_id=root.household_id,
                original_occurrence_key="2030-04-03T10:00",
                action="override",
                override_event_id=moved.id,
            ),
        )
    )
    session.commit()

    rows = read_authorized_range(
        session,
        identity=school_session["parent"],
        range_start=datetime(2030, 3, 31, tzinfo=UTC),
        range_end=datetime(2030, 4, 12, tzinfo=UTC),
        homeschool_only=True,
    )["occurrences"]

    assert [row["original_occurrence_key"] for row in rows] == [
        "2030-04-01T10:00",
        "2030-04-03T10:00",
    ]
    assert cancelled.id not in {row["event_id"] for row in rows}
    child_id = str(school_session["children"][0].id)
    assert [_backref_dates(row) for row in rows] == [
        [(child_id, "2030-04-01")],
        [(child_id, "2030-04-09")],
    ]


@pytest.mark.parametrize(
    ("all_day", "start_local", "end_local", "expected_dates"),
    [
        (False, "2030-05-08T04:30", "2030-05-08T05:00", ["2030-05-07"]),
        (True, "2030-05-08", "2030-05-09", ["2030-05-07", "2030-05-08"]),
    ],
)
def test_direct_and_selected_occurrence_use_household_days_and_midnight_exclusion(
    school_session,
    all_day: bool,
    start_local: str,
    end_local: str,
    expected_dates: list[str],
) -> None:
    event = _school_event(
        school_session,
        title="Travel lesson",
        start_local=start_local,
        end_local=end_local,
        timezone="UTC",
        all_day=all_day,
        student_indexes=(0,),
    )
    session = school_session["session"]
    session.commit()

    direct = pack_links(
        session,
        household_id=event.household_id,
        identity=school_session["parent"],
        event_ids=[event.id],
    )[event.id]
    occurrence = fetch_household_occurrences(
        session,
        household_id=event.household_id,
        range_start=event.start_utc.replace(tzinfo=UTC) - timedelta(days=1),
        range_end=event.end_utc.replace(tzinfo=UTC) + timedelta(days=1),
    )[0]
    selected = pack_occurrence(
        session,
        event=event,
        occurrence=occurrence,
        actor=school_session["parent"],
    )

    child_id = str(school_session["children"][0].id)
    expected = [(child_id, value) for value in expected_dates]
    assert _backref_dates(direct) == expected
    assert _backref_dates(selected) == expected


def test_school_link_setup_queries_are_batched_and_range_read_is_read_only(
    school_session,
) -> None:
    session = school_session["session"]
    first = _school_event(
        school_session,
        title="Batch 0",
        start_local="2030-06-01T09:00",
        end_local="2030-06-01T10:00",
    )
    event_ids = [first.id]
    for index in range(1, 16):
        event_ids.append(
            _school_event(
                school_session,
                title=f"Batch {index}",
                start_local=f"2030-06-{index + 1:02d}T09:00",
                end_local=f"2030-06-{index + 1:02d}T10:00",
            ).id
        )
    session.commit()

    statements: list[str] = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement.lstrip().split(None, 1)[0].upper())

    engine = session.get_bind()
    sqlalchemy_event.listen(engine, "before_cursor_execute", capture)
    try:
        pack_links(
            session,
            household_id=school_session["household_id"],
            identity=school_session["parent"],
            event_ids=event_ids,
        )
        pack_selects = statements.count("SELECT")
        statements.clear()
        read_authorized_range(
            session,
            identity=school_session["parent"],
            range_start=datetime(2030, 6, 1, tzinfo=UTC),
            range_end=datetime(2030, 6, 20, tzinfo=UTC),
            homeschool_only=True,
        )
    finally:
        sqlalchemy_event.remove(engine, "before_cursor_execute", capture)

    assert pack_selects <= 18
    assert not {"INSERT", "UPDATE", "DELETE"}.intersection(statements)
