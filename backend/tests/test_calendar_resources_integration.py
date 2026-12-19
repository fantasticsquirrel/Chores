from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json

import pytest

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarRecurrenceException,
)
from app.models.enums import UserRole
from app.schemas.calendar import CreateResourceRequest, UpdateResourceRequest
from app.services.calendar.access import CalendarError, actor_member, sync_household_members
from app.services.calendar.resources import (
    create_resource_no_commit,
    delete_resource_no_commit,
    list_resources,
    update_resource_no_commit,
)
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def resource_session(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-resources.db'}")
    monkeypatch.setenv("SECRET_KEY", "q" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Resource home", timezone="UTC")
        other = household_with_owner(session, name="Other home", timezone="UTC")
        child = Child(household_id=household.id, name="Sam", active=True)
        session.add(child)
        session.flush()
        parent = User(
            household_id=household.id,
            email="resource-parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        second_parent = User(
            household_id=household.id,
            email="resource-second@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        child_user = User(
            household_id=household.id,
            email="resource-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        outsider = User(
            household_id=other.id,
            email="resource-outsider@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        session.add_all((parent, second_parent, child_user, outsider))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session, household_id=household.id, module_key="calendar", enabled=True
        )
        modules.set_household_access(
            session, household_id=other.id, module_key="calendar", enabled=True
        )
        sync_household_members(session, household_id=household.id)
        sync_household_members(session, household_id=other.id)
        session.commit()
        yield session, parent, second_parent, child_user, outsider


def _resource(session, parent: User, name: str = "Family car"):
    return create_resource_no_commit(
        session,
        identity=parent,
        payload=CreateResourceRequest(
            operation_id=f"create-{name}", name=name, kind="vehicle"
        ),
    )


def _event(session, actor: User, *, title: str, start: datetime, status: str = "confirmed"):
    member = actor_member(session, actor)
    row = CalendarEvent(
        household_id=actor.household_id,
        created_by_member_id=member.id,
        organizer_member_id=member.id,
        scope="personal",
        title=title,
        status=status,
        busy_mode="busy",
        all_day=False,
        start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
        end_local=(start + timedelta(hours=1)).replace(tzinfo=None).isoformat(timespec="minutes"),
        timezone="UTC",
        start_utc=start,
        end_utc=start + timedelta(hours=1),
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    session.add(row)
    session.flush()
    return row


def _daily_recurrence(*, count: int) -> str:
    return json.dumps(
        {
            "frequency": "daily",
            "interval": 1,
            "weekdays": [],
            "month_days": [],
            "months": [],
            "end": {"kind": "after_count", "count": count},
            "nonexistent_time": "skip",
            "ambiguous_time": "earlier",
            "short_month": "skip",
            "leap_day": "leap_years_only",
            "excluded_dates": [],
            "additional_dates": [],
        }
    )


def _reserve(
    session,
    *,
    event: CalendarEvent,
    resource_id: str,
    start: datetime,
    via_transport: bool = False,
) -> None:
    if via_transport:
        session.add(
            CalendarEventTransportLeg(
                event_id=event.id,
                household_id=event.household_id,
                driver_member_id=event.organizer_member_id,
                kind="pickup",
                start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
                end_local=(start + timedelta(hours=1))
                .replace(tzinfo=None)
                .isoformat(timespec="minutes"),
                timezone="UTC",
                resource_ids_json=json.dumps([resource_id]),
            )
        )
        return
    session.add(
        CalendarEventResource(
            event_id=event.id,
            resource_id=resource_id,
            household_id=event.household_id,
            start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
            end_local=(start + timedelta(hours=1))
            .replace(tzinfo=None)
            .isoformat(timespec="minutes"),
            timezone="UTC",
        )
    )


def test_resource_list_is_parent_active_only_and_household_scoped(resource_session) -> None:
    session, parent, _, child, outsider = resource_session
    active = _resource(session, parent, "Active car")
    retired = _resource(session, parent, "Retired room")
    retired.active = False
    outsider_resource = _resource(session, outsider, "Other car")
    session.commit()

    assert [row.id for row in list_resources(session, identity=parent)] == [active.id]
    with pytest.raises(CalendarError) as denied:
        list_resources(session, identity=child)
    assert denied.value.code == "forbidden"
    assert outsider_resource.id not in {
        row.id for row in list_resources(session, identity=parent)
    }


@pytest.mark.parametrize("via_transport", [False, True])
def test_in_use_resource_cannot_be_retired_without_leaking_event(via_transport, resource_session) -> None:
    session, parent, second_parent, _, _ = resource_session
    resource = _resource(session, parent)
    future = datetime.now(UTC) + timedelta(days=10)
    hidden = _event(
        session,
        second_parent,
        title="Private undisclosed appointment",
        start=future,
    )
    if via_transport:
        session.add(
            CalendarEventTransportLeg(
                event_id=hidden.id,
                household_id=parent.household_id,
                driver_member_id=actor_member(session, second_parent).id,
                kind="pickup",
                start_local=(future - timedelta(minutes=30)).replace(tzinfo=None).isoformat(timespec="minutes"),
                end_local=future.replace(tzinfo=None).isoformat(timespec="minutes"),
                timezone="UTC",
                resource_ids_json=json.dumps([resource.id]),
            )
        )
    else:
        session.add(
            CalendarEventResource(
                event_id=hidden.id,
                resource_id=resource.id,
                household_id=parent.household_id,
                start_local=future.replace(tzinfo=None).isoformat(timespec="minutes"),
                end_local=(future + timedelta(hours=1)).replace(tzinfo=None).isoformat(timespec="minutes"),
                timezone="UTC",
            )
        )
    session.commit()

    for mutation in (
        lambda: update_resource_no_commit(
            session,
            identity=parent,
            resource_id=resource.id,
            payload=UpdateResourceRequest(
                operation_id="retire-update", expected_version=1, active=False
            ),
        ),
        lambda: delete_resource_no_commit(
            session,
            identity=parent,
            resource_id=resource.id,
            expected_version=1,
        ),
    ):
        with pytest.raises(CalendarError) as blocked:
            mutation()
        assert blocked.value.code == "resource_in_use"
        assert hidden.title not in blocked.value.message
        session.rollback()
        resource = session.get(type(resource), resource.id)
        assert resource.active is True and resource.version == 1


def test_historical_and_inactive_use_does_not_block_retirement(resource_session) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent)
    for start, status in (
        (datetime.now(UTC) - timedelta(days=10), "confirmed"),
        (datetime.now(UTC) + timedelta(days=10), "cancelled"),
        (datetime.now(UTC) + timedelta(days=20), "deleted"),
    ):
        row = _event(session, parent, title=f"{status} use", start=start, status=status)
        session.add(
            CalendarEventResource(
                event_id=row.id,
                resource_id=resource.id,
                household_id=parent.household_id,
                start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
                end_local=(start + timedelta(hours=1)).replace(tzinfo=None).isoformat(timespec="minutes"),
                timezone="UTC",
            )
        )
    session.commit()
    retired = delete_resource_no_commit(
        session, identity=parent, resource_id=resource.id, expected_version=1
    )
    assert retired.active is False and retired.version == 2
    session.commit()

    with pytest.raises(CalendarError) as no_reactivation:
        update_resource_no_commit(
            session,
            identity=parent,
            resource_id=resource.id,
            payload=UpdateResourceRequest(
                operation_id="reactivate", expected_version=2, active=True
            ),
        )
    assert no_reactivation.value.code == "resource_retired"


def test_future_recurring_use_blocks_retirement_after_original_date(resource_session) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, "Recurring car")
    start = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(days=2)
    recurring = _event(session, parent, title="Daily route", start=start)
    recurring.recurrence_json = json.dumps(
        {
            "frequency": "daily",
            "interval": 1,
            "weekdays": [],
            "month_days": [],
            "months": [],
            "end": {"kind": "after_count", "count": 6},
            "nonexistent_time": "skip",
            "ambiguous_time": "earlier",
            "short_month": "skip",
            "leap_day": "leap_years_only",
            "excluded_dates": [],
            "additional_dates": [],
        }
    )
    session.add(
        CalendarEventResource(
            event_id=recurring.id,
            resource_id=resource.id,
            household_id=parent.household_id,
            start_local=recurring.start_local,
            end_local=recurring.end_local,
            timezone="UTC",
        )
    )
    session.commit()

    with pytest.raises(CalendarError) as blocked:
        delete_resource_no_commit(
            session, identity=parent, resource_id=resource.id, expected_version=1
        )
    assert blocked.value.code == "resource_in_use"


@pytest.mark.parametrize("via_transport", [False, True])
@pytest.mark.parametrize("mutation_kind", ["patch", "delete"])
def test_later_recurring_series_blocks_every_retirement_path(
    resource_session, via_transport: bool, mutation_kind: str
) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, f"Later {via_transport} {mutation_kind}")
    start = datetime.now(UTC).replace(second=0, microsecond=0) + timedelta(days=31)
    recurring = _event(session, parent, title="Later daily route", start=start)
    recurring.recurrence_json = _daily_recurrence(count=2)
    _reserve(
        session,
        event=recurring,
        resource_id=resource.id,
        start=start,
        via_transport=via_transport,
    )
    session.commit()

    if mutation_kind == "patch":
        mutation = lambda: update_resource_no_commit(
            session,
            identity=parent,
            resource_id=resource.id,
            payload=UpdateResourceRequest(
                operation_id=f"retire-{via_transport}",
                expected_version=1,
                active=False,
            ),
        )
    else:
        mutation = lambda: delete_resource_no_commit(
            session,
            identity=parent,
            resource_id=resource.id,
            expected_version=1,
        )
    with pytest.raises(CalendarError) as blocked:
        mutation()
    assert blocked.value.code == "resource_in_use"
    session.rollback()
    unchanged = session.get(type(resource), resource.id)
    assert unchanged.active is True and unchanged.version == 1


def test_consecutive_cancelled_occurrences_do_not_hide_later_use(resource_session) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, "Excluded-date car")
    start = datetime.now(UTC).replace(second=0, microsecond=0) + timedelta(days=1)
    recurring = _event(session, parent, title="Exception-heavy route", start=start)
    recurring.recurrence_json = _daily_recurrence(count=6)
    _reserve(session, event=recurring, resource_id=resource.id, start=start)
    for offset in range(4):
        session.add(
            CalendarRecurrenceException(
                event_id=recurring.id,
                household_id=parent.household_id,
                original_occurrence_key=(start + timedelta(days=offset))
                .replace(tzinfo=None)
                .isoformat(timespec="minutes"),
                action="cancel",
            )
        )
    session.commit()

    with pytest.raises(CalendarError) as blocked:
        delete_resource_no_commit(
            session, identity=parent, resource_id=resource.id, expected_version=1
        )
    assert blocked.value.code == "resource_in_use"


def test_sparse_future_leap_day_series_blocks_retirement(resource_session) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, "Leap-day room")
    year = datetime.now(UTC).year + 3
    while True:
        try:
            start = datetime(year, 2, 29, 9, tzinfo=UTC)
            break
        except ValueError:
            year += 1
    recurring = _event(session, parent, title="Leap-day booking", start=start)
    recurring.recurrence_json = json.dumps(
        {
            "frequency": "yearly",
            "interval": 1,
            "weekdays": [],
            "month_days": [29],
            "months": [2],
            "end": {"kind": "after_count", "count": 2},
            "nonexistent_time": "skip",
            "ambiguous_time": "earlier",
            "short_month": "skip",
            "leap_day": "leap_years_only",
            "excluded_dates": [],
            "additional_dates": [],
        }
    )
    _reserve(session, event=recurring, resource_id=resource.id, start=start)
    session.commit()

    with pytest.raises(CalendarError) as blocked:
        delete_resource_no_commit(
            session, identity=parent, resource_id=resource.id, expected_version=1
        )
    assert blocked.value.code == "resource_in_use"


def test_moved_future_override_with_its_own_resource_blocks_retirement(
    resource_session,
) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, "Override-only car")
    start = datetime.now(UTC).replace(second=0, microsecond=0) + timedelta(days=1)
    recurring = _event(session, parent, title="Parent series", start=start)
    recurring.recurrence_json = _daily_recurrence(count=40)
    original = start + timedelta(days=30)
    moved = _event(
        session,
        parent,
        title="Moved resource occurrence",
        start=start + timedelta(days=45),
    )
    moved.series_parent_id = recurring.id
    _reserve(
        session,
        event=moved,
        resource_id=resource.id,
        start=start + timedelta(days=45),
    )
    session.add(
        CalendarRecurrenceException(
            event_id=recurring.id,
            household_id=parent.household_id,
            original_occurrence_key=original.replace(tzinfo=None).isoformat(
                timespec="minutes"
            ),
            action="override",
            override_event_id=moved.id,
        )
    )
    session.commit()

    with pytest.raises(CalendarError) as blocked:
        delete_resource_no_commit(
            session, identity=parent, resource_id=resource.id, expected_version=1
        )
    assert blocked.value.code == "resource_in_use"


@pytest.mark.parametrize("via_transport", [False, True])
def test_later_interval_blocks_after_event_body_has_ended(
    resource_session, via_transport: bool
) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, f"Late interval {via_transport}")
    now = datetime.now(UTC).replace(second=0, microsecond=0)
    ended = _event(
        session, parent, title="Just-ended appointment", start=now - timedelta(hours=2)
    )
    _reserve(
        session,
        event=ended,
        resource_id=resource.id,
        start=now - timedelta(minutes=15),
        via_transport=via_transport,
    )
    session.commit()

    with pytest.raises(CalendarError) as blocked:
        delete_resource_no_commit(
            session, identity=parent, resource_id=resource.id, expected_version=1
        )
    assert blocked.value.code == "resource_in_use"


def test_exhausted_recurring_use_does_not_block_retirement(resource_session) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, "Exhausted series room")
    start = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(days=10)
    recurring = _event(session, parent, title="Finished series", start=start)
    recurring.recurrence_json = _daily_recurrence(count=2)
    _reserve(session, event=recurring, resource_id=resource.id, start=start)
    session.commit()

    retired = delete_resource_no_commit(
        session, identity=parent, resource_id=resource.id, expected_version=1
    )
    assert retired.active is False and retired.version == 2


def test_invalid_stored_recurrence_fails_closed_without_retirement(
    resource_session,
) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, "Invalid-series car")
    start = datetime.now(UTC).replace(second=0, microsecond=0) + timedelta(days=1)
    recurring = _event(session, parent, title="Invalid stored series", start=start)
    recurring.recurrence_json = "{not-json"
    _reserve(session, event=recurring, resource_id=resource.id, start=start)
    session.commit()

    with pytest.raises(CalendarError) as blocked:
        delete_resource_no_commit(
            session, identity=parent, resource_id=resource.id, expected_version=1
        )
    assert blocked.value.code == "service_unavailable"
    session.rollback()
    unchanged = session.get(type(resource), resource.id)
    assert unchanged.active is True and unchanged.version == 1


def test_historical_reservation_on_ongoing_event_does_not_block(resource_session) -> None:
    session, parent, _, _, _ = resource_session
    resource = _resource(session, parent, "Past-use room")
    now = datetime.now(UTC).replace(second=0, microsecond=0)
    ongoing = _event(
        session, parent, title="Long event", start=now - timedelta(hours=2)
    )
    ongoing.end_utc = now + timedelta(hours=2)
    ongoing.end_local = (now + timedelta(hours=2)).replace(tzinfo=None).isoformat(
        timespec="minutes"
    )
    session.add(
        CalendarEventResource(
            event_id=ongoing.id,
            resource_id=resource.id,
            household_id=parent.household_id,
            start_local=(now - timedelta(hours=2)).replace(tzinfo=None).isoformat(
                timespec="minutes"
            ),
            end_local=(now - timedelta(hours=1)).replace(tzinfo=None).isoformat(
                timespec="minutes"
            ),
            timezone="UTC",
        )
    )
    session.commit()
    retired = delete_resource_no_commit(
        session, identity=parent, resource_id=resource.id, expected_version=1
    )
    assert retired.active is False
