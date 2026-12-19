from __future__ import annotations

import json
from datetime import UTC, date, datetime, time
from pathlib import Path

import pytest
from starlette.responses import Response
from sqlalchemy import select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarRecurrenceException,
    CalendarResource,
)
from app.models.enums import UserRole
from app.schemas.calendar import AllDayEventTime, RecurrenceRule, TimedEventTime
from app.schemas.calendar_schedule import AvailabilityRequest
from app.services.calendar.access import CalendarError, sync_household_members
from app.services.calendar.availability import (
    CandidateInterval,
    calculate_availability,
    recheck_for_write,
)
from app.services.calendar.recurrence import preview_recurrence
from household_fixtures import household_with_owner


def test_schedule_router_is_path_relative_and_preview_matches_wire() -> None:
    from app.api import calendar_schedule
    from app.schemas.calendar_schedule import RecurrencePreviewRequest, RecurrencePreviewResponse

    assert {route.path for route in calendar_schedule.router.routes} == {
        "/recurrence/preview",
        "/availability",
    }
    payload = RecurrencePreviewRequest.model_validate(
        {
            "time": {
                "all_day": False,
                "start": "2026-03-07T02:30",
                "end": "2026-03-07T03:30",
                "timezone": "America/Chicago",
            },
            "timezone": "America/Chicago",
            "recurrence": {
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
            },
            "count": 3,
        }
    )
    response = Response()
    body = calendar_schedule.recurrence_preview(payload, response, object())
    assert response.headers["Cache-Control"] == "private, no-store"
    assert isinstance(body, dict)
    body = RecurrencePreviewResponse.model_validate(body).model_dump(mode="json")
    assert [item["start"] for item in body["occurrences"]] == [
        "2026-03-07T02:30",
        "2026-03-09T02:30",
        "2026-03-10T02:30",
    ]
    assert body["warnings"][0]["code"] == "nonexistent_time_skipped"


def test_wire_recurrence_preview_handles_short_months_extras_and_all_day() -> None:
    timed = TimedEventTime(
        all_day=False,
        start="2026-01-31T09:00",
        end="2026-01-31T10:00",
        timezone="America/Chicago",
    )
    rule = RecurrenceRule.model_validate(
        {
            "frequency": "monthly",
            "interval": 1,
            "month_days": [31],
            "end": {"kind": "after_count", "count": 4},
            "short_month": "skip",
            "excluded_dates": ["2026-03-31"],
            "additional_dates": ["2026-02-20"],
        }
    )

    preview = preview_recurrence(timed, rule, count=4)

    assert [item["start"] for item in preview["occurrences"]] == [
        "2026-01-31T09:00",
        "2026-02-20T09:00",
        "2026-05-31T09:00",
        "2026-07-31T09:00",
    ]
    assert any(item["code"] == "short_month_skipped" for item in preview["warnings"])

    all_day = preview_recurrence(
        AllDayEventTime(all_day=True, start=date(2026, 3, 7), end=date(2026, 3, 9), timezone="America/Chicago"),
        RecurrenceRule.model_validate(
            {"frequency": "daily", "end": {"kind": "after_count", "count": 2}}
        ),
        count=2,
    )
    assert [(item["start"], item["end"]) for item in all_day["occurrences"]] == [
        ("2026-03-07", "2026-03-09"),
        ("2026-03-08", "2026-03-10"),
    ]


@pytest.fixture
def schedule_session(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'schedule.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "s" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Schedule home", timezone="UTC")
        owner = session.scalar(select(User).where(User.id == household.owner_user_id))
        second_parent = User(
            household_id=household.id,
            email="second-parent@example.test",
            password_hash="not-used",
            role=UserRole.PARENT,
        )
        child = Child(household_id=household.id, name="Sam", active=True)
        other_child = Child(household_id=household.id, name="Jo", active=True)
        session.add_all((second_parent, child, other_child))
        session.flush()
        child_user = User(
            household_id=household.id,
            email="sam-schedule@example.test",
            password_hash="not-used",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        session.add(child_user)
        session.flush()
        sync_household_members(session, household_id=household.id)
        session.commit()
        members = {
            ("user", member.user_id)
            if member.user_id is not None
            else ("child", member.child_id): member
            for member in sync_household_members(
                session, household_id=household.id
            )
        }
        yield session, owner, second_parent, child_user, members


def _request(
    member_id: str,
    *,
    start: time,
    resource_ids: list[str] | None = None,
) -> AvailabilityRequest:
    return AvailabilityRequest(
        required_member_ids=[member_id],
        optional_member_ids=[],
        resource_ids=resource_ids or [],
        driver_member_ids=[],
        duration_minutes=60,
        window_start=date(2026, 6, 1),
        window_end=date(2026, 6, 2),
        timezone="UTC",
        earliest_local_time=start,
        latest_local_time=time(21),
        preferred_weekdays=[],
        step_minutes=15,
        buffer_before_minutes=0,
        buffer_after_minutes=0,
    )


def _event(
    *,
    household_id: int,
    creator_id: str,
    title: str,
    start: datetime,
    end: datetime,
    scope: str = "selected",
    recurrence: dict | None = None,
) -> CalendarEvent:
    return CalendarEvent(
        household_id=household_id,
        created_by_member_id=creator_id,
        organizer_member_id=creator_id,
        scope=scope,
        title=title,
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
        end_local=end.replace(tzinfo=None).isoformat(timespec="minutes"),
        timezone="UTC",
        start_utc=start,
        end_utc=end,
        recurrence_json=json.dumps(recurrence) if recurrence else None,
        tags_json="[]",
        screen_mode="hidden",
        version=1,
    )


def test_real_availability_redacts_private_events_and_scopes_children(schedule_session) -> None:
    session, owner, second_parent, child_user, members = schedule_session
    owner_member = members[("user", owner.id)]
    second_member = members[("user", second_parent.id)]
    sam = members[("child", child_user.child_id)]
    jo = next(
        member
        for (kind, child_id), member in members.items()
        if kind == "child" and child_id != child_user.child_id
    )
    private = _event(
        household_id=owner.household_id,
        creator_id=second_member.id,
        title="Sensitive appointment title",
        start=datetime(2026, 6, 1, 16, tzinfo=UTC),
        end=datetime(2026, 6, 1, 17, tzinfo=UTC),
        scope="personal",
    )
    session.add(private)
    session.flush()
    session.add(
        CalendarEventParticipant(
            event_id=private.id,
            household_id=owner.household_id,
            member_id=second_member.id,
            role="required",
            response="going",
        )
    )
    session.flush()

    result = calculate_availability(session, owner, _request(second_member.id, start=time(16)))
    assert result["conflicts"][0]["severity"] == "unknown"
    assert result["conflicts"][0]["subject_id"] is None
    assert "Sensitive" not in repr(result)

    own = calculate_availability(session, child_user, _request(sam.id, start=time(12)))
    assert own["checked_horizon"]["complete"] is True
    with pytest.raises(CalendarError) as forbidden:
        calculate_availability(session, child_user, _request(jo.id, start=time(12)))
    assert forbidden.value.status_code == 403


def test_driver_legs_resources_and_cancelled_occurrences_use_actual_intervals(schedule_session) -> None:
    session, owner, _, child_user, members = schedule_session
    owner_member = members[("user", owner.id)]
    sam = members[("child", child_user.child_id)]
    event = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Club",
        start=datetime(2026, 6, 1, 15, tzinfo=UTC),
        end=datetime(2026, 6, 1, 17, tzinfo=UTC),
    )
    car = CalendarResource(household_id=owner.household_id, name="Family car", kind="vehicle", active=True)
    session.add_all((event, car))
    session.flush()
    session.add_all(
        (
            CalendarEventParticipant(
                event_id=event.id,
                household_id=owner.household_id,
                member_id=sam.id,
                role="required",
                response="going",
            ),
            CalendarEventParticipant(
                event_id=event.id,
                household_id=owner.household_id,
                member_id=owner_member.id,
                role="driver",
                response="going",
            ),
            CalendarEventTransportLeg(
                event_id=event.id,
                household_id=owner.household_id,
                driver_member_id=owner_member.id,
                kind="dropoff",
                start_local="2026-06-01T14:30",
                end_local="2026-06-01T15:00",
                timezone="UTC",
                resource_ids_json=json.dumps([car.id]),
            ),
            CalendarEventResource(
                event_id=event.id,
                household_id=owner.household_id,
                resource_id=car.id,
                start_local="2026-06-01T16:00",
                end_local="2026-06-01T17:00",
                timezone="UTC",
            ),
        )
    )
    session.flush()

    during_club = calculate_availability(session, owner, _request(owner_member.id, start=time(16)))
    assert not any(item["severity"] == "blocking" for item in during_club["conflicts"])
    during_drive = calculate_availability(session, owner, _request(owner_member.id, start=time(14, 30)))
    assert during_drive["conflicts"][0]["reason"] == "travel"
    resource = calculate_availability(session, owner, _request(sam.id, start=time(16), resource_ids=[car.id]))
    assert any(item["subject_kind"] == "resource" for item in resource["conflicts"])

    simple_preview = calculate_availability(session, owner, _request(sam.id, start=time(16)))
    rechecked = recheck_for_write(
        session,
        owner,
        CandidateInterval(
            datetime(2026, 6, 1, 16, tzinfo=UTC),
            datetime(2026, 6, 1, 17, tzinfo=UTC),
            required_subject_ids=(sam.id,),
        ),
        expected_conflict_token=simple_preview["conflict_acknowledgement_token"],
        allow_overlap=True,
    )
    assert rechecked.token == simple_preview["conflict_acknowledgement_token"]

    recurring = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Daily practice",
        start=datetime(2026, 6, 1, 9, tzinfo=UTC),
        end=datetime(2026, 6, 1, 10, tzinfo=UTC),
        recurrence={"frequency": "daily", "interval": 1, "end": {"kind": "after_count", "count": 2}},
    )
    session.add(recurring)
    session.flush()
    session.add_all(
        (
            CalendarEventParticipant(
                event_id=recurring.id,
                household_id=owner.household_id,
                member_id=sam.id,
                role="required",
                response="going",
            ),
            CalendarRecurrenceException(
                event_id=recurring.id,
                household_id=owner.household_id,
                original_occurrence_key="2026-06-02T09:00:00",
                action="cancel",
            ),
        )
    )
    session.flush()
    day_two = _request(sam.id, start=time(9)).model_copy(
        update={"window_start": date(2026, 6, 2), "window_end": date(2026, 6, 3)}
    )
    cancelled = calculate_availability(session, owner, day_two)
    assert not any(item["reason"] == "busy" for item in cancelled["conflicts"])
