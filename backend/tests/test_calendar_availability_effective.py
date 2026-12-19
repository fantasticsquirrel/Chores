from __future__ import annotations

from datetime import UTC, date, datetime, time
import json

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarRecurrenceException,
    CalendarResource,
)
from app.models.enums import UserRole
from app.schemas.calendar_schedule import AvailabilityRequest
from app.services.calendar.access import actor_member, sync_household_members
from app.services.calendar.availability import calculate_availability
from household_fixtures import household_with_owner


@pytest.fixture
def availability_session(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv(
        "DATABASE_URL", f"sqlite:///{tmp_path / 'availability-effective.sqlite'}"
    )
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Availability home", timezone="UTC"
        )
        owner = session.scalar(select(User).where(User.id == household.owner_user_id))
        assert owner is not None
        first = Child(household_id=household.id, name="First", active=True)
        second = Child(household_id=household.id, name="Second", active=True)
        session.add_all((first, second))
        session.flush()
        sync_household_members(session, household_id=household.id)
        session.commit()
        yield session, owner, first, second


def _request(
    member_id: str,
    *,
    day: date,
    start: time,
    resource_ids: list[str] | None = None,
) -> AvailabilityRequest:
    return AvailabilityRequest(
        required_member_ids=[member_id],
        optional_member_ids=[],
        resource_ids=resource_ids or [],
        driver_member_ids=[],
        duration_minutes=30,
        window_start=day,
        window_end=date.fromordinal(day.toordinal() + 1),
        timezone="UTC",
        earliest_local_time=start,
        latest_local_time=time(23, 59),
        preferred_weekdays=[],
        step_minutes=15,
        buffer_before_minutes=0,
        buffer_after_minutes=0,
    )


def _has_conflict(result: dict[str, object], *, reason: str | None = None) -> bool:
    conflicts = result["conflicts"]
    assert isinstance(conflicts, list)
    return any(
        item["severity"] in {"blocking", "warning"}
        and (reason is None or item["reason"] == reason)
        for item in conflicts
    )


def test_availability_uses_effective_override_people_intervals_and_responses(
    availability_session,
) -> None:
    session, owner, first_child, second_child = availability_session
    owner_member = actor_member(session, owner)
    members = {
        row.child_id: row
        for row in session.scalars(
            select(type(owner_member)).where(
                type(owner_member).household_id == owner.household_id,
                type(owner_member).child_id.in_((first_child.id, second_child.id)),
            )
        )
    }
    first_member = members[first_child.id]
    second_member = members[second_child.id]
    root = CalendarEvent(
        household_id=owner.household_id,
        created_by_member_id=owner_member.id,
        organizer_member_id=owner_member.id,
        scope="family",
        title="Root plan",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2034-06-01T09:00",
        end_local="2034-06-01T11:00",
        timezone="UTC",
        start_utc=datetime(2034, 6, 1, 9, tzinfo=UTC),
        end_utc=datetime(2034, 6, 1, 11, tzinfo=UTC),
        recurrence_json=json.dumps(
            {
                "frequency": "daily",
                "interval": 1,
                "end": {"kind": "after_count", "count": 4},
            }
        ),
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    moved = CalendarEvent(
        household_id=owner.household_id,
        created_by_member_id=owner_member.id,
        organizer_member_id=owner_member.id,
        scope="family",
        title="Effective plan",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2034-06-02T15:00",
        end_local="2034-06-02T15:30",
        timezone="UTC",
        start_utc=datetime(2034, 6, 2, 15, tzinfo=UTC),
        end_utc=datetime(2034, 6, 2, 15, 30, tzinfo=UTC),
        series_parent_id=root.id,
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    car = CalendarResource(
        household_id=owner.household_id,
        name="Family car",
        kind="vehicle",
        active=True,
    )
    session.add_all((root, moved, car))
    session.flush()
    session.add_all(
        (
            CalendarEventParticipant(
                event_id=root.id,
                household_id=owner.household_id,
                member_id=first_member.id,
                role="required",
                response="going",
            ),
            CalendarEventParticipant(
                event_id=moved.id,
                household_id=owner.household_id,
                member_id=second_member.id,
                role="required",
                response="going",
            ),
            CalendarEventParticipant(
                event_id=moved.id,
                household_id=owner.household_id,
                member_id=owner_member.id,
                role="driver",
                response="going",
            ),
            CalendarEventTransportLeg(
                event_id=moved.id,
                household_id=owner.household_id,
                driver_member_id=owner_member.id,
                kind="dropoff",
                start_local="2034-06-02T14:30",
                end_local="2034-06-02T15:00",
                timezone="UTC",
                resource_ids_json=json.dumps([car.id]),
            ),
            CalendarEventResource(
                event_id=moved.id,
                household_id=owner.household_id,
                resource_id=car.id,
                start_local="2034-06-02T15:00",
                end_local="2034-06-02T15:30",
                timezone="UTC",
            ),
            CalendarRecurrenceException(
                event_id=root.id,
                household_id=owner.household_id,
                original_occurrence_key="2034-06-02T09:00",
                action="override",
                override_event_id=moved.id,
            ),
            CalendarRecurrenceException(
                event_id=root.id,
                household_id=owner.household_id,
                original_occurrence_key="2034-06-04T09:00",
                action="cancel",
            ),
        )
    )
    session.flush()
    session.add(
        CalendarEventOccurrenceResponse(
            event_id=root.id,
            household_id=owner.household_id,
            member_id=first_member.id,
            original_occurrence_key="2034-06-03T09:00",
            response="declined",
            responded_at=datetime(2034, 5, 1, tzinfo=UTC),
        )
    )
    session.commit()

    assert _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(first_member.id, day=date(2034, 6, 1), start=time(9)),
        )
    )
    assert not _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(first_member.id, day=date(2034, 6, 2), start=time(9)),
        )
    )
    assert _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(second_member.id, day=date(2034, 6, 2), start=time(15)),
        )
    )
    assert not _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(second_member.id, day=date(2034, 6, 2), start=time(15, 30)),
        )
    )
    assert _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(owner_member.id, day=date(2034, 6, 2), start=time(14, 30)),
        ),
        reason="travel",
    )
    assert _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(
                first_member.id,
                day=date(2034, 6, 2),
                start=time(14, 30),
                resource_ids=[car.id],
            ),
        ),
        reason="travel",
    )
    assert not _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(first_member.id, day=date(2034, 6, 3), start=time(9)),
        )
    )
    assert not _has_conflict(
        calculate_availability(
            session,
            owner,
            _request(first_member.id, day=date(2034, 6, 4), start=time(9)),
        )
    )
