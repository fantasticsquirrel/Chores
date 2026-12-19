from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import CalendarEvent, CalendarMember, CalendarRecurrenceException
from app.models.calendar_alerts import CalendarReminderTrigger
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification
from app.services.calendar.alert_materialization import refresh_due_window_no_commit
from app.services.calendar.alert_preferences import sync_preferences_from_compatibility
from app.services.calendar.alerts import CalendarChange, materialize_event_triggers, record_event_change
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.modules import ModuleService
from app.services.notification_preferences import update_user_notification_settings

_ = ALL_MODELS

ROOT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
PROMOTED_KEY = "2027-01-12T16:00"
PRESERVED_KEY = "2027-01-19T16:00"
PRESERVED_START = datetime(2027, 1, 19, 16, tzinfo=UTC)


@pytest.fixture
def session(tmp_path: Path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'calendar-quiet-promotion.db'}", future=True
    )
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False, expire_on_commit=False) as value:
        yield value
    engine.dispose()


def _seed(session: Session) -> tuple[User, User, CalendarEvent]:
    household = Household(id=1, name="Home", timezone="UTC", owner_user_id=1)
    parent = User(
        id=1,
        household_id=1,
        email="parent@example.test",
        password_hash="unused",
        role=UserRole.PARENT_ADMIN,
        active=True,
    )
    child_record = Child(id=1, household_id=1, name="Child", active=True)
    session.add(household)
    session.flush()
    session.add(child_record)
    session.flush()
    child = User(
        id=2,
        household_id=1,
        email="child@example.test",
        password_hash="unused",
        role=UserRole.CHILD,
        child_id=child_record.id,
        active=True,
    )
    session.add_all((parent, child))
    session.flush()
    ModuleService().ensure_catalog(session)
    session.add(HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True))
    parent_member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111",
        household_id=1,
        kind="parent",
        user_id=parent.id,
        display_name="Parent",
        accent="#123456",
    )
    child_member = CalendarMember(
        id="22222222-2222-2222-2222-222222222222",
        household_id=1,
        kind="child",
        child_id=child_record.id,
        display_name="Child",
        accent="#654321",
    )
    session.add_all((parent_member, child_member))
    session.flush()
    event = CalendarEvent(
        id=ROOT_ID,
        household_id=1,
        created_by_member_id=child_member.id,
        organizer_member_id=child_member.id,
        scope="personal",
        title="Private weekly swim",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2027-01-05T16:00",
        end_local="2027-01-05T17:00",
        timezone="UTC",
        start_utc=datetime(2027, 1, 5, 16, tzinfo=UTC),
        end_utc=datetime(2027, 1, 5, 17, tzinfo=UTC),
        recurrence_json=json.dumps(
            {
                "frequency": "weekly",
                "interval": 1,
                "weekdays": ["TU"],
                "month_days": [],
                "months": [],
                "end": {"kind": "after_count", "count": 4},
                "nonexistent_time": "skip",
                "ambiguous_time": "earlier",
                "short_month": "skip",
                "leap_day": "leap_years_only",
                "excluded_dates": [],
                "additional_dates": [],
            }
        ),
        reminder_rules_json=json.dumps(
            [
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["native_push"],
                },
                {
                    "kind": "offset",
                    "amount": 10,
                    "unit": "minutes",
                    "channels": ["native_push"],
                },
            ]
        ),
        version=1,
        screen_mode="hidden",
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
        updated_at=datetime(2026, 12, 1, tzinfo=UTC),
    )
    session.add(event)
    session.flush()
    settings = update_user_notification_settings(
        session,
        child.id,
        "calendar",
        {
            "native_push_enabled": True,
            "quiet_hours_enabled": True,
            "quiet_hours_start": "15:00",
            "quiet_hours_end": "16:00",
            "quiet_hours_timezone": "UTC",
        },
    )
    sync_preferences_from_compatibility(session, user=child, settings=settings)
    return parent, child, event


def _preserved_triggers(session: Session) -> list[CalendarReminderTrigger]:
    return list(
        session.scalars(
            select(CalendarReminderTrigger)
            .where(
                CalendarReminderTrigger.event_id == ROOT_ID,
                CalendarReminderTrigger.original_occurrence_key == PRESERVED_KEY,
            )
            .order_by(CalendarReminderTrigger.due_at, CalendarReminderTrigger.id)
        )
    )


def _rule_logical_key(
    event: CalendarEvent,
    user: User,
    *,
    rule_revision: int,
    rule_index: int,
    event_version: int | None = None,
) -> str:
    return (
        f"calendar:{event.id}:{PRESERVED_KEY}:{user.id}:"
        f"v{event.version if event_version is None else event_version}:"
        f"r{rule_revision}:{rule_index}"
    )


def test_quiet_deferred_rule_survives_different_occurrence_promotion_once(
    session: Session,
) -> None:
    parent, child, event = _seed(session)
    assert materialize_event_triggers(
        session,
        event,
        [child],
        PRESERVED_KEY,
        occurrence_start=PRESERVED_START,
        occurrence_end=PRESERVED_START + timedelta(hours=1),
        now=datetime(2027, 1, 19, 15, 44, tzinfo=UTC),
    ) == 2

    run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 19, 15, 45, tzinfo=UTC), limit=50
    )
    before_promotion = _preserved_triggers(session)
    assert [(row.state, row.due_at) for row in before_promotion] == [
        ("scheduled", datetime(2027, 1, 19, 15, 50)),
        ("scheduled", datetime(2027, 1, 19, 16, 0)),
    ]

    event.version = 2
    session.add(
        CalendarRecurrenceException(
            event_id=event.id,
            household_id=event.household_id,
            original_occurrence_key=PROMOTED_KEY,
            action="cancel",
        )
    )
    session.flush()
    record_event_change(
        session,
        household_id=1,
        actor=parent,
        event=event,
        change=CalendarChange(
            kind="occurrence_promoted", original_occurrence_key=PROMOTED_KEY
        ),
    )
    assert all(row.event_version == 2 for row in before_promotion)

    for minute in (46, 47, 48):
        refresh_due_window_no_commit(
            session, now=datetime(2027, 1, 19, 15, minute, tzinfo=UTC), limit=50
        )

    preserved = _preserved_triggers(session)
    assert len(preserved) == 2
    assert {row.id for row in preserved} == {row.id for row in before_promotion}
    assert {row.channels_json for row in preserved} == {'["native_push"]'}

    run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 19, 15, 50, tzinfo=UTC), limit=50
    )
    run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 19, 16, 0, tzinfo=UTC), limit=50
    )
    preserved = _preserved_triggers(session)
    assert [row.state for row in preserved] == ["queued", "queued"]
    assert len({row.notification_id for row in preserved}) == 2
    notifications = session.scalars(
        select(Notification).where(
            Notification.id.in_({row.notification_id for row in preserved})
        )
    ).all()
    assert len(notifications) == 2


def test_reconciled_mutable_states_keep_rule_identity_and_invalidation(
    session: Session,
) -> None:
    _, child, event = _seed(session)
    event.reminder_rules_json = json.dumps(
        [
            {
                "kind": "offset",
                "amount": amount,
                "unit": "minutes",
                "channels": channels,
            }
            for amount, channels in (
                (15, ["native_push"]),
                (10, ["in_app"]),
                (5, ["in_app", "native_push"]),
            )
        ]
    )
    assert materialize_event_triggers(
        session,
        event,
        [child],
        PRESERVED_KEY,
        occurrence_start=PRESERVED_START,
        occurrence_end=PRESERVED_START + timedelta(hours=1),
        now=datetime(2027, 1, 19, 15, 44, tzinfo=UTC),
    ) == 3
    rows = _preserved_triggers(session)
    revision = rows[0].rule_revision
    by_index = {
        index: next(
            row
            for row in rows
            if row.logical_key
            == _rule_logical_key(
                event,
                child,
                rule_revision=revision,
                rule_index=index,
                event_version=1,
            )
        )
        for index in range(3)
    }
    for index, replacement_id in enumerate(
        (
            "00000000-0000-0000-0000-000000000003",
            "00000000-0000-0000-0000-000000000002",
            "00000000-0000-0000-0000-000000000001",
        )
    ):
        by_index[index].id = replacement_id
    session.flush()
    original_ids = {row.id for row in rows}
    by_index[0].state = "scheduled"
    by_index[0].due_at = datetime(2027, 1, 19, 16, 5)
    by_index[0].snoozed_until = by_index[0].due_at
    by_index[1].state = "queued"
    by_index[1].due_at = datetime(2027, 1, 19, 16, 6)
    by_index[2].state = "dismissed"
    by_index[2].due_at = datetime(2027, 1, 19, 16, 7)
    by_index[2].dismissed_at = datetime(2027, 1, 19, 15, 43)
    event.version = 2
    by_index[0].event_version = event.version
    by_index[1].event_version = event.version
    session.flush()

    assert materialize_event_triggers(
        session,
        event,
        [child],
        PRESERVED_KEY,
        occurrence_start=PRESERVED_START,
        occurrence_end=PRESERVED_START + timedelta(hours=1),
        now=datetime(2027, 1, 19, 15, 44, tzinfo=UTC),
    ) == 0
    preserved = _preserved_triggers(session)
    assert {row.id for row in preserved} == original_ids
    assert {row.state for row in preserved} == {"scheduled", "queued", "dismissed"}
    assert all(row.event_version == event.version for row in preserved)
    assert next(row for row in preserved if row.state == "scheduled").snoozed_until
    assert {row.channels_json for row in preserved} == {
        '["native_push"]',
        '["in_app"]',
        '["in_app","native_push"]',
    }

    invalidated = by_index[0]
    invalidated.state = "invalidated"
    invalidated.invalidation_reason = "rule_changed"
    event.version = 3
    by_index[1].event_version = event.version
    session.flush()
    assert materialize_event_triggers(
        session,
        event,
        [child],
        PRESERVED_KEY,
        occurrence_start=PRESERVED_START,
        occurrence_end=PRESERVED_START + timedelta(hours=1),
        now=datetime(2027, 1, 19, 15, 44, tzinfo=UTC),
    ) == 1
    assert invalidated.state == "invalidated"
    assert invalidated.invalidation_reason == "rule_changed"
    active = [
        row for row in _preserved_triggers(session) if row.state != "invalidated"
    ]
    assert len(active) == 3
    replacement = next(
        row for row in active if row.id not in original_ids
    )
    assert replacement.logical_key == _rule_logical_key(
        event,
        child,
        rule_revision=revision,
        rule_index=0,
    )
    assert replacement.due_at == datetime(2027, 1, 19, 15, 45)
    assert replacement.channels_json == '["native_push"]'
    assert by_index[1].logical_key == _rule_logical_key(
        event,
        child,
        rule_revision=revision,
        rule_index=1,
        event_version=1,
    )
    assert by_index[2].logical_key == _rule_logical_key(
        event,
        child,
        rule_revision=revision,
        rule_index=2,
        event_version=1,
    )


def test_staggered_horizon_refresh_keeps_distinct_rule_identity(
    session: Session,
) -> None:
    _, child, event = _seed(session)
    event.start_local = "2027-04-01T16:00"
    event.end_local = "2027-04-01T17:00"
    event.start_utc = datetime(2027, 4, 1, 16, tzinfo=UTC)
    event.end_utc = datetime(2027, 4, 1, 17, tzinfo=UTC)
    event.recurrence_json = None
    event.reminder_rules_json = json.dumps(
        [
            {
                "kind": "offset",
                "amount": 50,
                "unit": "days",
                "channels": ["native_push"],
            },
            {
                "kind": "offset",
                "amount": 40,
                "unit": "days",
                "channels": ["in_app"],
            },
        ]
    )
    session.flush()

    assert refresh_due_window_no_commit(
        session, now=datetime(2027, 1, 1, 12, tzinfo=UTC), limit=1
    ) == 1
    first = session.scalars(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.event_id == event.id
        )
    ).one()
    revision = first.rule_revision
    assert first.logical_key == (
        f"calendar:{event.id}:{event.start_local}:{child.id}:"
        f"v{event.version}:r{revision}:0"
    )
    assert first.due_at == datetime(2027, 2, 10, 16)
    first.due_at = datetime(2027, 3, 1, 16)
    first.snoozed_until = first.due_at
    session.flush()

    assert refresh_due_window_no_commit(
        session, now=datetime(2027, 2, 20, 16, tzinfo=UTC), limit=1
    ) == 1
    rows = session.scalars(
        select(CalendarReminderTrigger)
        .where(CalendarReminderTrigger.event_id == event.id)
        .order_by(CalendarReminderTrigger.logical_key)
    ).all()
    assert len(rows) == 2
    assert rows[0].id == first.id
    assert rows[0].due_at == datetime(2027, 3, 1, 16)
    assert rows[0].snoozed_until == datetime(2027, 3, 1, 16)
    assert rows[1].logical_key == (
        f"calendar:{event.id}:{event.start_local}:{child.id}:"
        f"v{event.version}:r{revision}:1"
    )
    assert rows[1].due_at == datetime(2027, 2, 20, 16)
    assert rows[1].channels_json == '["in_app"]'


def test_mixed_quiet_companion_cannot_replace_canonical_rule(
    session: Session,
) -> None:
    _, child, event = _seed(session)
    event.reminder_rules_json = json.dumps(
        [
            {
                "kind": "offset",
                "amount": 15,
                "unit": "minutes",
                "channels": ["in_app", "native_push"],
            }
        ]
    )
    assert materialize_event_triggers(
        session,
        event,
        [child],
        PRESERVED_KEY,
        occurrence_start=PRESERVED_START,
        occurrence_end=PRESERVED_START + timedelta(hours=1),
        now=datetime(2027, 1, 19, 15, 44, tzinfo=UTC),
    ) == 1
    run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 19, 15, 45, tzinfo=UTC), limit=50
    )
    rows = _preserved_triggers(session)
    assert len(rows) == 2
    canonical = next(
        row for row in rows if row.logical_key.startswith(f"calendar:{event.id}:")
    )
    quiet = next(
        row for row in rows if row.logical_key.startswith("calendar:quiet:")
    )
    assert canonical.state == "queued"
    assert canonical.channels_json == '["in_app","native_push"]'
    assert quiet.state == "scheduled"
    assert quiet.due_at == datetime(2027, 1, 19, 16)
    assert quiet.channels_json == '["native_push"]'

    canonical.state = "invalidated"
    canonical.invalidation_reason = "rule_changed"
    event.version = 2
    quiet.event_version = event.version
    session.flush()

    assert materialize_event_triggers(
        session,
        event,
        [child],
        PRESERVED_KEY,
        occurrence_start=PRESERVED_START,
        occurrence_end=PRESERVED_START + timedelta(hours=1),
        now=datetime(2027, 1, 19, 15, 44, tzinfo=UTC),
    ) == 1
    replacement = next(
        row
        for row in _preserved_triggers(session)
        if row.id not in {canonical.id, quiet.id}
    )
    assert replacement.logical_key == _rule_logical_key(
        event,
        child,
        rule_revision=canonical.rule_revision,
        rule_index=0,
    )
    assert replacement.due_at == datetime(2027, 1, 19, 15, 45)
    assert replacement.channels_json == '["in_app","native_push"]'
    assert quiet.logical_key.startswith("calendar:quiet:")
    assert quiet.state == "scheduled"
