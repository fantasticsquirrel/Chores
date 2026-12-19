from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarMember,
)
from app.models.calendar_alerts import CalendarReminderTrigger
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification
from app.services.calendar.alert_recipients import event_reminder_member_ids
from app.services.calendar.alert_authorization import (
    calendar_notification_delivery_authorized,
)
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alerts import (
    invalidate_calendar_alerts,
    materialize_event_triggers,
)
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.event_actions import set_rsvp_no_commit
from app.services.modules import ModuleService

_ = ALL_MODELS


@pytest.fixture
def calendar_session(tmp_path: Path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'calendar-rsvp-consent.db'}", future=True
    )
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    session = Session(engine, autoflush=False, expire_on_commit=False)
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _seed_people(session: Session) -> tuple[User, User, CalendarMember, CalendarMember]:
    household = Household(
        id=1, name="RSVP home", timezone="Europe/Berlin", owner_user_id=1
    )
    declining_user = User(
        id=1,
        household_id=1,
        email="declining@example.test",
        password_hash="unused",
        role=UserRole.PARENT_ADMIN,
        active=True,
    )
    attending_user = User(
        id=2,
        household_id=1,
        email="attending@example.test",
        password_hash="unused",
        role=UserRole.PARENT,
        active=True,
    )
    session.add(household)
    session.flush()
    session.add_all((declining_user, attending_user))
    session.flush()
    ModuleService().ensure_catalog(session)
    session.add(
        HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True)
    )
    declining_member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111",
        household_id=1,
        kind="parent",
        user_id=declining_user.id,
        child_id=None,
        display_name="Declining parent",
        accent="#123456",
    )
    attending_member = CalendarMember(
        id="22222222-2222-2222-2222-222222222222",
        household_id=1,
        kind="parent",
        user_id=attending_user.id,
        child_id=None,
        display_name="Attending parent",
        accent="#654321",
    )
    session.add_all((declining_member, attending_member))
    session.flush()
    return declining_user, attending_user, declining_member, attending_member


def _one_off_event(
    session: Session,
    *,
    organizer: CalendarMember,
    other: CalendarMember,
    all_day: bool,
) -> tuple[CalendarEvent, str]:
    current = datetime.now(UTC).replace(second=0, microsecond=0)
    if all_day:
        local_start = current.date() + timedelta(days=2)
        start = datetime.combine(local_start, time.min, tzinfo=UTC)
        end = start + timedelta(days=1)
        start_local = local_start.isoformat()
        end_local = (local_start + timedelta(days=1)).isoformat()
        rules = [{"kind": "offset", "amount": 1, "unit": "days", "channels": ["in_app"]}]
        canonical_key = f"{start_local}T00:00"
    else:
        start = current + timedelta(minutes=30)
        end = start + timedelta(hours=1)
        start_local = start.strftime("%Y-%m-%dT%H:%M")
        end_local = end.strftime("%Y-%m-%dT%H:%M")
        rules = [{"kind": "offset", "amount": 30, "unit": "minutes", "channels": ["in_app"]}]
        canonical_key = start_local
    event = CalendarEvent(
        id=(
            "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
            if not all_day
            else "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
        ),
        household_id=1,
        created_by_member_id=organizer.id,
        organizer_member_id=organizer.id,
        scope="family",
        title="Consent regression",
        status="confirmed",
        busy_mode="busy",
        all_day=all_day,
        start_local=start_local,
        end_local=end_local,
        timezone="UTC",
        start_utc=start,
        end_utc=end,
        reminder_rules_json=json.dumps(rules),
        screen_mode="hidden",
        version=1,
        created_at=current,
        updated_at=current,
    )
    session.add(event)
    session.flush()
    session.add_all(
        CalendarEventParticipant(
            event_id=event.id,
            member_id=member.id,
            household_id=1,
            role="required",
            response="going",
        )
        for member in (organizer, other)
    )
    session.flush()
    return event, canonical_key


@pytest.mark.parametrize("all_day", [False, True], ids=["timed", "all-day"])
def test_one_off_occurrence_decline_blocks_refresh_and_due_reminder(
    calendar_session: Session, all_day: bool
) -> None:
    session = calendar_session
    declining_user, attending_user, declining_member, attending_member = _seed_people(
        session
    )
    event, canonical_key = _one_off_event(
        session,
        organizer=declining_member,
        other=attending_member,
        all_day=all_day,
    )

    set_rsvp_no_commit(
        session,
        event=event,
        identity=declining_user,
        response="declined",
        expected_version=1,
        original_occurrence_key=canonical_key,
    )

    response = session.scalars(select(CalendarEventOccurrenceResponse)).one()
    assert response.original_occurrence_key == canonical_key
    scheduled = session.scalars(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.event_id == event.id,
            CalendarReminderTrigger.state == "scheduled",
        )
    ).all()
    assert {trigger.user_id for trigger in scheduled} == {attending_user.id}
    assert len(scheduled) == 1
    due = scheduled[0].due_at
    assert due is not None
    assert session.scalar(
        select(CalendarReminderTrigger.id).where(
            CalendarReminderTrigger.event_id == event.id,
            CalendarReminderTrigger.user_id == attending_user.id,
            CalendarReminderTrigger.state == "scheduled",
        )
    ) == scheduled[0].id
    due = due.replace(tzinfo=UTC) if due.tzinfo is None else due.astimezone(UTC)

    result = run_calendar_due_pass_in_session(session, now=due, limit=10)
    assert result == {"claimed": 1, "queued": 1}
    upcoming = session.scalars(
        select(Notification).where(Notification.category == "upcoming")
    ).all()
    assert [notification.user_id for notification in upcoming] == [attending_user.id]
    attending_notification = session.scalars(
        select(Notification).where(
            Notification.category == "upcoming",
            Notification.user_id == attending_user.id,
        )
    ).first()
    assert attending_notification is not None
    assert calendar_notification_delivery_authorized(
        session,
        notification=attending_notification,
        user=attending_user,
        channel="in_app",
    )
    assert run_calendar_due_pass_in_session(session, now=due, limit=10) == {}
    assert [
        notification.user_id
        for notification in session.scalars(
            select(Notification).where(Notification.category == "upcoming")
        ).all()
    ] == [attending_user.id]

    set_rsvp_no_commit(
        session,
        event=event,
        identity=attending_user,
        response="declined",
        expected_version=2,
        original_occurrence_key=canonical_key,
    )
    assert not calendar_notification_delivery_authorized(
        session,
        notification=attending_notification,
        user=attending_user,
        channel="in_app",
    )
    set_rsvp_no_commit(
        session,
        event=event,
        identity=declining_user,
        response="going",
        expected_version=3,
        original_occurrence_key=canonical_key,
    )
    set_rsvp_no_commit(
        session,
        event=event,
        identity=attending_user,
        response="going",
        expected_version=4,
        original_occurrence_key=canonical_key,
    )
    assert event_reminder_member_ids(session, root_event=event) == {
        declining_member.id,
        attending_member.id,
    }
    assert not calendar_notification_delivery_authorized(
        session,
        notification=attending_notification,
        user=attending_user,
        channel="in_app",
    )
    attending_trigger = session.scalars(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.notification_id == attending_notification.id
        )
    ).one()
    assert attending_trigger.event_version == event.version
    assert ":v2:r1:0" in attending_trigger.logical_key
    assert run_calendar_due_pass_in_session(session, now=due, limit=10) == {
        "claimed": 1,
        "queued": 1,
    }
    notifications = session.scalars(
        select(Notification)
        .where(Notification.category == "upcoming")
        .order_by(Notification.user_id)
    ).all()
    assert [notification.user_id for notification in notifications] == [
        declining_user.id,
        attending_user.id,
    ]
    assert calendar_notification_delivery_authorized(
        session,
        notification=notifications[0],
        user=declining_user,
        channel="in_app",
    )
    assert run_calendar_due_pass_in_session(session, now=due, limit=10) == {}


@pytest.mark.parametrize("all_day", [False, True], ids=["timed", "all-day"])
def test_direct_one_off_materialization_reconciles_both_identity_directions(
    calendar_session: Session, all_day: bool
) -> None:
    session = calendar_session
    _, attending_user, declining_member, attending_member = _seed_people(session)
    event, canonical_key = _one_off_event(
        session,
        organizer=declining_member,
        other=attending_member,
        all_day=all_day,
    )
    now = event.created_at.replace(tzinfo=UTC)

    assert materialize_event_triggers(
        session, event, [attending_user], None, now=now
    ) == 1
    trigger = session.scalars(select(CalendarReminderTrigger)).one()
    immutable_key = trigger.logical_key
    assert materialize_event_triggers(
        session, event, [attending_user], canonical_key, now=now
    ) == 0
    assert trigger.logical_key == immutable_key
    assert trigger.original_occurrence_key == canonical_key
    assert materialize_event_triggers(
        session, event, [attending_user], None, now=now
    ) == 0
    assert trigger.original_occurrence_key == canonical_key

    assert invalidate_calendar_alerts(
        session,
        household_id=event.household_id,
        event_id=event.id,
        reason="direct_identity_test",
    ) == 1
    assert materialize_event_triggers(
        session, event, [attending_user], canonical_key, now=now
    ) == 0
    assert session.scalars(select(CalendarReminderTrigger)).all() == [trigger]
    assert trigger.state == "invalidated"
    assert trigger.logical_key == immutable_key


def test_legacy_all_day_single_root_marker_and_dismissal_are_preserved(
    calendar_session: Session,
) -> None:
    session = calendar_session
    _, attending_user, declining_member, attending_member = _seed_people(session)
    event, canonical_key = _one_off_event(
        session,
        organizer=declining_member,
        other=attending_member,
        all_day=True,
    )
    preference = get_or_create_preferences(session, user=attending_user)
    legacy_key = canonical_key[:10]
    legacy_logical_key = (
        f"calendar:{event.id}:{legacy_key}:{attending_user.id}:"
        f"v{event.version}:r{preference.version}:0"
    )
    trigger = CalendarReminderTrigger(
        household_id=event.household_id,
        user_id=attending_user.id,
        event_id=event.id,
        original_occurrence_key=legacy_key,
        kind="upcoming",
        channels_json='["in_app"]',
        logical_key=legacy_logical_key,
        due_at=event.start_utc - timedelta(days=1),
        expires_at=event.end_utc,
        event_version=event.version,
        rule_revision=preference.version,
        state="dismissed",
        dismissed_at=event.created_at,
    )
    session.add(trigger)
    session.flush()

    assert materialize_event_triggers(
        session,
        event,
        [attending_user],
        canonical_key,
        now=event.created_at.replace(tzinfo=UTC),
    ) == 0
    assert materialize_event_triggers(
        session,
        event,
        [attending_user],
        None,
        now=event.created_at.replace(tzinfo=UTC),
    ) == 0
    assert session.scalars(select(CalendarReminderTrigger)).all() == [trigger]
    assert trigger.original_occurrence_key == legacy_key
    assert trigger.logical_key == legacy_logical_key
    assert trigger.state == "dismissed"


def test_recurring_all_day_first_marker_migrates_only_on_exact_identity(
    calendar_session: Session,
) -> None:
    session = calendar_session
    _, attending_user, declining_member, attending_member = _seed_people(session)
    event, first_key = _one_off_event(
        session,
        organizer=declining_member,
        other=attending_member,
        all_day=True,
    )
    event.recurrence_json = json.dumps(
        {
            "frequency": "daily",
            "interval": 1,
            "weekdays": [],
            "month_days": [],
            "months": [],
            "end": {"kind": "after_count", "count": 2},
            "nonexistent_time": "skip",
            "ambiguous_time": "earlier",
            "short_month": "skip",
            "leap_day": "leap_years_only",
            "excluded_dates": [],
            "additional_dates": [],
        }
    )
    session.flush()
    now = event.created_at.replace(tzinfo=UTC)

    assert materialize_event_triggers(
        session, event, [attending_user], None, now=now
    ) == 1
    first = session.scalars(select(CalendarReminderTrigger)).one()
    first_logical_key = first.logical_key
    assert first.original_occurrence_key is None
    assert materialize_event_triggers(
        session,
        event,
        [attending_user],
        first_key,
        occurrence_start=event.start_utc,
        occurrence_end=event.end_utc,
        now=now,
    ) == 0
    assert first.original_occurrence_key == first_key
    assert first.logical_key == first_logical_key

    second_key = (
        datetime.fromisoformat(first_key) + timedelta(days=1)
    ).isoformat(timespec="minutes")
    assert materialize_event_triggers(
        session,
        event,
        [attending_user],
        second_key,
        occurrence_start=event.start_utc + timedelta(days=1),
        occurrence_end=event.end_utc + timedelta(days=1),
        now=now,
    ) == 1
    triggers = session.scalars(
        select(CalendarReminderTrigger).order_by(
            CalendarReminderTrigger.original_occurrence_key
        )
    ).all()
    assert {trigger.original_occurrence_key for trigger in triggers} == {
        first_key,
        second_key,
    }
    assert len({trigger.logical_key for trigger in triggers}) == 2


def test_recurring_occurrence_decline_stays_scoped_to_its_explicit_key(
    calendar_session: Session,
) -> None:
    session = calendar_session
    declining_user, _, declining_member, attending_member = _seed_people(session)
    event, first_key = _one_off_event(
        session,
        organizer=declining_member,
        other=attending_member,
        all_day=False,
    )
    event.recurrence_json = json.dumps(
        {
            "frequency": "daily",
            "interval": 1,
            "weekdays": [],
            "month_days": [],
            "months": [],
            "end": {"kind": "after_count", "count": 2},
            "nonexistent_time": "skip",
            "ambiguous_time": "earlier",
            "short_month": "skip",
            "leap_day": "leap_years_only",
            "excluded_dates": [],
            "additional_dates": [],
        }
    )
    second_key = (datetime.fromisoformat(first_key) + timedelta(days=1)).isoformat(
        timespec="minutes"
    )
    session.flush()

    set_rsvp_no_commit(
        session,
        event=event,
        identity=declining_user,
        response="declined",
        original_occurrence_key=first_key,
    )

    assert event_reminder_member_ids(
        session, root_event=event, original_occurrence_key=first_key
    ) == {attending_member.id}
    assert event_reminder_member_ids(
        session, root_event=event, original_occurrence_key=second_key
    ) == {declining_member.id, attending_member.id}
    assert event_reminder_member_ids(session, root_event=event) == {
        declining_member.id,
        attending_member.id,
    }

    participant = session.get(
        CalendarEventParticipant,
        {
            "event_id": event.id,
            "member_id": attending_member.id,
            "household_id": event.household_id,
        },
    )
    assert participant is not None
    participant.response = "declined"
    session.flush()
    assert event_reminder_member_ids(session, root_event=event) == {
        declining_member.id
    }
