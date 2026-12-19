from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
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
from app.services.calendar.access import actor_member, sync_household_members
from app.services.calendar.read import read_authorized_range
from app.services.calendar.read_conflicts import occurrence_conflict_keys
from app.services.calendar.read_occurrences import InternalOccurrence
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


def _daily(count: int) -> str:
    return json.dumps(
        {
            "frequency": "daily",
            "interval": 1,
            "end": {"kind": "after_count", "count": count},
        }
    )


@pytest.fixture
def integrity_session(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv(
        "DATABASE_URL", f"sqlite:///{tmp_path / 'range-integrity.sqlite'}"
    )
    monkeypatch.setenv("SECRET_KEY", "i" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Integrity home", timezone="America/New_York"
        )
        owner = session.scalar(select(User).where(User.id == household.owner_user_id))
        assert owner is not None
        second_parent = User(
            household_id=household.id,
            email="integrity-parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        child = Child(household_id=household.id, name="Reader", active=True)
        session.add_all((second_parent, child))
        session.flush()
        child_user = User(
            household_id=household.id,
            email="integrity-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        session.add(child_user)
        session.flush()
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
        yield session, owner, second_parent, child_user


def _event(
    *,
    household_id: int,
    creator_id: str,
    title: str,
    start_local: str,
    end_local: str,
    timezone: str = "UTC",
    recurrence_json: str | None = None,
    status: str = "confirmed",
    scope: str = "family",
    start_offset_choice: str | None = None,
    end_offset_choice: str | None = None,
) -> CalendarEvent:
    zone = ZoneInfo(timezone)
    start_value = datetime.fromisoformat(start_local).replace(
        tzinfo=zone, fold=1 if start_offset_choice == "later" else 0
    )
    end_value = datetime.fromisoformat(end_local).replace(
        tzinfo=zone, fold=1 if end_offset_choice == "later" else 0
    )
    return CalendarEvent(
        household_id=household_id,
        created_by_member_id=creator_id,
        organizer_member_id=creator_id,
        scope=scope,
        title=title,
        status=status,
        busy_mode="busy",
        all_day=False,
        start_local=start_local,
        end_local=end_local,
        timezone=timezone,
        start_offset_choice=start_offset_choice,
        end_offset_choice=end_offset_choice,
        start_utc=start_value.astimezone(UTC),
        end_utc=end_value.astimezone(UTC),
        recurrence_json=recurrence_json,
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )


def _override(
    session,
    *,
    root: CalendarEvent,
    original_key: str,
    title: str,
    start_local: str,
    end_local: str,
    timezone: str = "UTC",
    status: str = "confirmed",
    start_offset_choice: str | None = None,
) -> CalendarEvent:
    row = _event(
        household_id=root.household_id,
        creator_id=root.created_by_member_id,
        title=title,
        start_local=start_local,
        end_local=end_local,
        timezone=timezone,
        status=status,
        start_offset_choice=start_offset_choice,
    )
    row.series_parent_id = root.id
    session.add(row)
    session.flush()
    session.add(
        CalendarRecurrenceException(
            event_id=root.id,
            household_id=root.household_id,
            original_occurrence_key=original_key,
            action="override",
            override_event_id=row.id,
        )
    )
    return row


def test_moved_overrides_use_effective_bounds_fold_and_root_identity(
    integrity_session,
) -> None:
    session, owner, _, _ = integrity_session
    owner_member = actor_member(session, owner)
    root = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Root",
        start_local="2030-01-05T09:00",
        end_local="2030-01-05T11:00",
        recurrence_json=_daily(2),
    )
    session.add(root)
    session.flush()
    early = _override(
        session,
        root=root,
        original_key="2030-01-05T09:00",
        title="Moved overnight",
        start_local="2029-12-31T23:00",
        end_local="2030-01-01T02:00",
    )
    late = _override(
        session,
        root=root,
        original_key="2030-01-06T09:00",
        title="Moved short",
        start_local="2030-02-01T10:00",
        end_local="2030-02-01T10:15",
    )

    dst_root = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="DST root",
        start_local="2034-11-02T01:30",
        end_local="2034-11-02T02:30",
        timezone="America/New_York",
        recurrence_json=_daily(4),
    )
    session.add(dst_root)
    session.flush()
    dst_override = _override(
        session,
        root=dst_root,
        original_key="2034-11-05T01:30",
        title="Later fold",
        start_local="2034-11-05T01:30",
        end_local="2034-11-05T02:15",
        timezone="America/New_York",
        start_offset_choice="later",
    )
    session.commit()

    tail = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2030, 1, 1, 1, tzinfo=UTC),
        range_end=datetime(2030, 1, 1, 3, tzinfo=UTC),
    )["occurrences"]
    assert [(row["event_id"], row["original_occurrence_key"]) for row in tail] == [
        (root.id, "2030-01-05T09:00")
    ]
    assert tail[0]["title"] == early.title
    assert tail[0]["display_start"] == "2029-12-31T23:00"
    assert tail[0]["display_end"] == "2030-01-01T02:00"

    assert read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2030, 1, 6, 10, tzinfo=UTC),
        range_end=datetime(2030, 1, 6, 11, tzinfo=UTC),
    )["occurrences"] == []
    assert read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2030, 2, 1, 10, 15, tzinfo=UTC),
        range_end=datetime(2030, 2, 1, 11, tzinfo=UTC),
    )["occurrences"] == []
    short = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2030, 2, 1, 10, 14, tzinfo=UTC),
        range_end=datetime(2030, 2, 1, 10, 16, tzinfo=UTC),
    )["occurrences"]
    assert [(row["event_id"], row["title"]) for row in short] == [
        (root.id, late.title)
    ]

    fold = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2034, 11, 5, 6, 30, tzinfo=UTC),
        range_end=datetime(2034, 11, 5, 7, 15, tzinfo=UTC),
    )["occurrences"]
    assert [(row["event_id"], row["title"]) for row in fold] == [
        (dst_root.id, dst_override.title)
    ]
    assert fold[0]["display_start"] == "2034-11-05T01:30"
    assert fold[0]["display_end"] == "2034-11-05T02:15"


def test_effective_cancelled_and_deleted_overrides_are_opt_in(
    integrity_session,
) -> None:
    session, owner, _, _ = integrity_session
    owner_member = actor_member(session, owner)
    root = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Status root",
        start_local="2031-03-01T09:00",
        end_local="2031-03-01T10:00",
        recurrence_json=_daily(2),
    )
    session.add(root)
    session.flush()
    cancelled = _override(
        session,
        root=root,
        original_key="2031-03-01T09:00",
        title="Cancelled move",
        start_local="2031-04-01T09:00",
        end_local="2031-04-01T10:00",
        status="cancelled",
    )
    deleted = _override(
        session,
        root=root,
        original_key="2031-03-02T09:00",
        title="Deleted move",
        start_local="2031-04-02T09:00",
        end_local="2031-04-02T10:00",
        status="deleted",
    )
    deleted.deleted_at = datetime(2031, 3, 1, tzinfo=UTC)
    session.commit()

    bounds = {
        "range_start": datetime(2031, 4, 1, tzinfo=UTC),
        "range_end": datetime(2031, 4, 3, tzinfo=UTC),
    }
    default_rows = read_authorized_range(
        session, identity=owner, **bounds
    )["occurrences"]
    assert [row["event_id"] for row in default_rows] == [root.id]
    assert default_rows[0]["title"] == cancelled.title
    assert default_rows[0]["has_conflict"] is False
    assert read_authorized_range(
        session, identity=owner, statuses=["confirmed"], **bounds
    )["occurrences"] == []
    cancelled_rows = read_authorized_range(
        session, identity=owner, statuses=["cancelled"], **bounds
    )["occurrences"]
    assert [row["event_id"] for row in cancelled_rows] == [root.id]
    assert cancelled_rows[0]["title"] == cancelled.title
    deleted_rows = read_authorized_range(
        session, identity=owner, statuses=["deleted"], **bounds
    )["occurrences"]
    assert [row["event_id"] for row in deleted_rows] == [root.id]
    assert deleted_rows[0]["title"] == deleted.title


def test_resource_filter_keeps_hidden_person_conflict_and_leg_only_matches(
    integrity_session,
) -> None:
    session, owner, second_parent, _ = integrity_session
    owner_member = actor_member(session, owner)
    second_member = actor_member(session, second_parent)
    car = CalendarResource(
        household_id=owner.household_id,
        name="Family car",
        kind="vehicle",
        active=True,
    )
    displayed = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Visible car plan",
        start_local="2032-05-01T10:00",
        end_local="2032-05-01T11:00",
        scope="selected",
    )
    hidden = _event(
        household_id=owner.household_id,
        creator_id=second_member.id,
        title="Secret parent plan",
        start_local="2032-05-01T10:30",
        end_local="2032-05-01T10:45",
        scope="personal",
    )
    leg_only = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Leg only",
        start_local="2032-05-01T12:00",
        end_local="2032-05-01T13:00",
    )
    touching = _event(
        household_id=owner.household_id,
        creator_id=owner_member.id,
        title="Touches leg",
        start_local="2032-05-01T11:00",
        end_local="2032-05-01T11:30",
    )
    session.add_all((car, displayed, hidden, leg_only, touching))
    session.flush()
    session.add_all(
        (
            CalendarEventParticipant(
                event_id=displayed.id,
                household_id=owner.household_id,
                member_id=second_member.id,
                role="required",
                response="going",
            ),
            CalendarEventParticipant(
                event_id=hidden.id,
                household_id=owner.household_id,
                member_id=second_member.id,
                role="required",
                response="going",
            ),
            CalendarEventResource(
                event_id=displayed.id,
                household_id=owner.household_id,
                resource_id=car.id,
                start_local="2032-05-01T10:00",
                end_local="2032-05-01T11:00",
                timezone="UTC",
            ),
            CalendarEventTransportLeg(
                event_id=leg_only.id,
                household_id=owner.household_id,
                driver_member_id=owner_member.id,
                kind="dropoff",
                start_local="2032-05-01T11:30",
                end_local="2032-05-01T12:00",
                timezone="UTC",
                resource_ids_json=json.dumps([car.id]),
            ),
            CalendarEventResource(
                event_id=touching.id,
                household_id=owner.household_id,
                resource_id=car.id,
                start_local="2032-05-01T11:00",
                end_local="2032-05-01T11:30",
                timezone="UTC",
            ),
        )
    )
    session.commit()

    rows = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2032, 5, 1, 9, tzinfo=UTC),
        range_end=datetime(2032, 5, 1, 14, tzinfo=UTC),
        resource_ids=[car.id],
    )["occurrences"]
    assert {row["event_id"] for row in rows} == {
        displayed.id,
        leg_only.id,
        touching.id,
    }
    by_id = {row["event_id"]: row for row in rows}
    assert by_id[displayed.id]["has_conflict"] is True
    assert by_id[leg_only.id]["has_conflict"] is False
    assert by_id[touching.id]["has_conflict"] is False
    assert hidden.id not in repr(rows)
    assert "Secret parent plan" not in repr(rows)


def test_override_effective_scope_can_hide_or_admit_without_duplicate_identity(
    integrity_session,
) -> None:
    session, owner, second_parent, _ = integrity_session
    second_member = actor_member(session, second_parent)
    hidden_root = _event(
        household_id=owner.household_id,
        creator_id=second_member.id,
        title="Visible root",
        start_local="2032-06-01T09:00",
        end_local="2032-06-01T10:00",
        recurrence_json=_daily(1),
        scope="family",
    )
    admitted_root = _event(
        household_id=owner.household_id,
        creator_id=second_member.id,
        title="Private root",
        start_local="2032-06-02T09:00",
        end_local="2032-06-02T10:00",
        recurrence_json=_daily(1),
        scope="personal",
    )
    session.add_all((hidden_root, admitted_root))
    session.flush()
    hidden = _override(
        session,
        root=hidden_root,
        original_key="2032-06-01T09:00",
        title="Private override",
        start_local="2032-07-01T09:00",
        end_local="2032-07-01T10:00",
    )
    hidden.scope = "personal"
    admitted = _override(
        session,
        root=admitted_root,
        original_key="2032-06-02T09:00",
        title="Family override",
        start_local="2032-07-02T09:00",
        end_local="2032-07-02T10:00",
    )
    admitted.scope = "family"
    session.commit()

    rows = read_authorized_range(
        session,
        identity=owner,
        range_start=datetime(2032, 7, 1, tzinfo=UTC),
        range_end=datetime(2032, 7, 3, tzinfo=UTC),
    )["occurrences"]
    assert [(row["event_id"], row["title"]) for row in rows] == [
        (admitted_root.id, admitted.title)
    ]
    assert hidden.id not in repr(rows)


def test_dense_simple_conflicts_skip_day_shift_and_keep_half_open_semantics(
    monkeypatch,
) -> None:
    start = datetime(2033, 1, 1, tzinfo=UTC)
    occurrences = [
        InternalOccurrence(
            event_id=f"event-{index}",
            effective_event_id=f"event-{index}",
            revision=1,
            start_utc=start + timedelta(minutes=index),
            end_utc=start + timedelta(minutes=index + 1),
            original_occurrence_key=f"2033-01-01T00:{index:02d}",
            person_ids=(f"person-{index}",),
            participant_ids=(f"person-{index}",),
            resource_ids=(),
            title=None,
            can_reveal=False,
        )
        for index in range(60)
    ]
    occurrences.extend(
        (
            InternalOccurrence(
                event_id="shared-a",
                effective_event_id="shared-a",
                revision=1,
                start_utc=start,
                end_utc=start + timedelta(hours=1),
                original_occurrence_key="2033-01-01T00:00",
                person_ids=("shared",),
                participant_ids=("shared",),
                resource_ids=(),
                title=None,
                can_reveal=False,
            ),
            InternalOccurrence(
                event_id="shared-touch",
                effective_event_id="shared-touch",
                revision=1,
                start_utc=start + timedelta(hours=1),
                end_utc=start + timedelta(hours=2),
                original_occurrence_key="2033-01-01T01:00",
                person_ids=("shared",),
                participant_ids=("shared",),
                resource_ids=(),
                title=None,
                can_reveal=False,
            ),
            InternalOccurrence(
                event_id="shared-overlap",
                effective_event_id="shared-overlap",
                revision=1,
                start_utc=start + timedelta(hours=1, minutes=30),
                end_utc=start + timedelta(hours=2, minutes=30),
                original_occurrence_key="2033-01-01T01:30",
                person_ids=("shared",),
                participant_ids=("shared",),
                resource_ids=(),
                title=None,
                can_reveal=False,
            ),
        )
    )
    events = {
        row.event_id: SimpleNamespace(
            id=row.event_id,
            status="confirmed",
            busy_mode="busy",
            start_local="2033-01-01T00:00",
            all_day=False,
            timezone="UTC",
        )
        for row in occurrences
    }
    context = SimpleNamespace(events=events, reservations={}, transport_legs={})

    def unexpected_shift(*_args, **_kwargs):
        raise AssertionError("simple occurrences must not calculate a day shift")

    monkeypatch.setattr(
        "app.services.calendar.read_conflicts._day_shift", unexpected_shift
    )
    conflicts = occurrence_conflict_keys(occurrences, context)
    assert conflicts == {
        (start + timedelta(hours=1), "shared-touch", "2033-01-01T01:00"),
        (
            start + timedelta(hours=1, minutes=30),
            "shared-overlap",
            "2033-01-01T01:30",
        ),
    }
