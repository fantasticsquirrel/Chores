from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import CalendarEvent, CalendarEventParticipant, CalendarMember
from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderTrigger,
)
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.services.calendar import alerts_due
from app.services.calendar.alert_materialization import refresh_due_window_no_commit
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alerts import (
    CalendarChange,
    materialize_event_triggers,
    record_event_change,
)
from app.services.modules import ModuleService
from app.services.notification_preferences import update_user_notification_settings

_ = ALL_MODELS


def _as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _session(tmp_path: Path) -> tuple[Session, object]:
    engine = create_engine(
        f"sqlite:///{tmp_path / 'calendar-rolling-alerts.db'}", future=True
    )
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    return Session(engine, autoflush=False, expire_on_commit=False), engine


def _seed(session: Session, *, now: datetime) -> tuple[User, CalendarMember]:
    household = Household(id=1, name="Home", timezone="UTC", owner_user_id=1)
    owner = User(
        id=1,
        household_id=1,
        email="rolling@example.test",
        password_hash="unused",
        role=UserRole.PARENT_ADMIN,
        active=True,
        created_at=now - timedelta(days=30),
    )
    session.add(household)
    session.flush()
    session.add(owner)
    session.flush()
    ModuleService().ensure_catalog(session)
    session.add(
        HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True)
    )
    member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111",
        household_id=1,
        kind="parent",
        user_id=owner.id,
        child_id=None,
        display_name="Owner",
        accent="#123456",
    )
    session.add(member)
    session.flush()
    return owner, member


def _event(
    session: Session,
    member: CalendarMember,
    *,
    event_id: str,
    start: datetime,
    rules: list[dict],
    recurrence_count: int | None = None,
) -> CalendarEvent:
    now = start - timedelta(hours=1)
    event = CalendarEvent(
        id=event_id,
        household_id=1,
        created_by_member_id=member.id,
        organizer_member_id=member.id,
        scope="family",
        title="Synthetic rolling reminder",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local=start.strftime("%Y-%m-%dT%H:%M"),
        end_local=(start + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M"),
        timezone="UTC",
        start_utc=start,
        end_utc=start + timedelta(hours=1),
        reminder_rules_json=json.dumps(rules),
        recurrence_json=(
            json.dumps(
                {
                    "frequency": "daily",
                    "interval": 1,
                    "weekdays": [],
                    "month_days": [],
                    "months": [],
                    "end": {"kind": "after_count", "count": recurrence_count},
                    "nonexistent_time": "skip",
                    "ambiguous_time": "earlier",
                    "short_month": "skip",
                    "leap_day": "leap_years_only",
                    "excluded_dates": [],
                    "additional_dates": [],
                }
            )
            if recurrence_count is not None
            else None
        ),
        screen_mode="hidden",
        version=1,
        created_at=now,
        updated_at=now,
    )
    session.add(event)
    session.flush()
    return event


def test_long_lead_recurring_refresh_finds_first_delivery_eligible_occurrence(
    tmp_path: Path,
) -> None:
    now = datetime(2027, 1, 1, 12, tzinfo=UTC)
    session, engine = _session(tmp_path)
    try:
        _, member = _seed(session, now=now)
        event = _event(
            session,
            member,
            event_id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
            start=now + timedelta(hours=1),
            rules=[
                {
                    "kind": "offset",
                    "amount": 364,
                    "unit": "days",
                    "channels": ["in_app"],
                }
            ],
            recurrence_count=370,
        )

        query_count = 0
        from sqlalchemy import event as sqlalchemy_event

        def count_query(*_args: object) -> None:
            nonlocal query_count
            query_count += 1

        sqlalchemy_event.listen(engine, "before_cursor_execute", count_query)
        assert refresh_due_window_no_commit(session, now=now, limit=1) == 1
        sqlalchemy_event.remove(engine, "before_cursor_execute", count_query)
        trigger = session.scalars(select(CalendarReminderTrigger)).one()
        assert trigger.event_id == event.id
        assert trigger.original_occurrence_key == "2027-12-31T13:00"
        assert trigger.due_at == datetime(2027, 1, 1, 13)
        assert trigger.due_at >= now.replace(tzinfo=None)
        assert query_count < 100
    finally:
        session.close()
        engine.dispose()


def test_small_refresh_limit_advances_past_existing_occurrence_key(
    tmp_path: Path,
) -> None:
    now = datetime(2027, 2, 1, 12, tzinfo=UTC)
    session, engine = _session(tmp_path)
    try:
        _, member = _seed(session, now=now)
        _event(
            session,
            member,
            event_id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
            start=now + timedelta(hours=1),
            rules=[{"kind": "at_start", "channels": ["in_app"]}],
            recurrence_count=3,
        )

        assert [
            refresh_due_window_no_commit(session, now=now, limit=1)
            for _ in range(4)
        ] == [1, 1, 1, 0]
        keys = session.scalars(
            select(CalendarReminderTrigger.original_occurrence_key).order_by(
                CalendarReminderTrigger.due_at
            )
        ).all()
        assert keys == [
            "2027-02-01T13:00",
            "2027-02-02T13:00",
            "2027-02-03T13:00",
        ]
    finally:
        session.close()
        engine.dispose()


def test_event_change_root_marker_cannot_duplicate_first_series_instance(
    tmp_path: Path,
) -> None:
    now = datetime.now(UTC).replace(second=0, microsecond=0)
    session, engine = _session(tmp_path)
    try:
        owner, member = _seed(session, now=now)
        event = _event(
            session,
            member,
            event_id="cccccccc-cccc-cccc-cccc-cccccccccccc",
            start=now + timedelta(minutes=16),
            rules=[
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ],
            recurrence_count=2,
        )
        result = record_event_change(
            session,
            household_id=1,
            actor=owner,
            event=event,
            change=CalendarChange(kind="created"),
        )
        assert result.triggers_created == 1
        assert refresh_due_window_no_commit(session, now=now, limit=10) == 1

        active_first = session.scalars(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.event_id == event.id,
                CalendarReminderTrigger.due_at
                == (now + timedelta(minutes=1)).replace(tzinfo=None),
                CalendarReminderTrigger.state.in_(("scheduled", "processing", "queued")),
            )
        ).all()
        assert len(active_first) == 1
        assert active_first[0].original_occurrence_key == event.start_local
    finally:
        session.close()
        engine.dispose()


def test_due_enqueue_rechecks_current_recipient_consent(tmp_path: Path) -> None:
    now = datetime(2027, 3, 10, 12, tzinfo=UTC)
    session, engine = _session(tmp_path)
    try:
        owner, member = _seed(session, now=now)
        event = _event(
            session,
            member,
            event_id="eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
            start=now + timedelta(minutes=15),
            rules=[
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ],
        )
        assert materialize_event_triggers(
            session, event, [owner], None, now=now
        ) == 1
        session.add(
            CalendarEventParticipant(
                event_id=event.id,
                member_id=member.id,
                household_id=1,
                role="required",
                response="declined",
            )
        )
        session.flush()

        result = alerts_due.run_calendar_due_pass_in_session(
            session, now=now, limit=1
        )
        assert result == {"claimed": 1, "invalidated": 1}
        assert session.scalars(select(Notification)).all() == []
    finally:
        session.close()
        engine.dispose()


def test_due_pass_restart_recovers_exact_lease_and_reports_redacted_backlog(
    tmp_path: Path,
) -> None:
    now = datetime(2027, 4, 1, 12, tzinfo=UTC)
    session, engine = _session(tmp_path)
    try:
        owner, member = _seed(session, now=now)
        preference = get_or_create_preferences(session, user=owner)
        triggers: list[CalendarReminderTrigger] = []
        for index in range(3):
            event = _event(
                session,
                member,
                event_id=f"dddddddd-dddd-dddd-dddd-{index:012d}",
                start=now + timedelta(minutes=15),
                rules=[
                    {
                        "kind": "offset",
                        "amount": 15,
                        "unit": "minutes",
                        "channels": ["in_app"],
                    }
                ],
            )
            assert materialize_event_triggers(
                session, event, [owner], None, now=now
            ) == 1
            triggers.append(
                session.scalars(
                    select(CalendarReminderTrigger).where(
                        CalendarReminderTrigger.event_id == event.id
                    )
                ).one()
            )
        triggers[0].state = "processing"
        triggers[0].due_at = (now - timedelta(seconds=1)).replace(tzinfo=None)
        triggers[0].lease_expires_at = (now + timedelta(seconds=60)).replace(
            tzinfo=None
        )
        expired = CalendarReminderTrigger(
            household_id=1,
            user_id=owner.id,
            event_id=triggers[0].event_id,
            kind="upcoming",
            channels_json='["in_app"]',
            logical_key="calendar:already-expired",
            due_at=(now - timedelta(hours=1)).replace(tzinfo=None),
            expires_at=(now - timedelta(minutes=1)).replace(tzinfo=None),
            event_version=1,
            rule_revision=preference.version,
            state="expired",
        )
        notification = Notification(
            household_id=1,
            user_id=owner.id,
            module_key="calendar",
            category="upcoming",
            title="Must not appear in diagnostics",
            body="Synthetic",
        )
        session.add_all((expired, notification))
        session.flush()
        session.add_all(
            (
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel="push:1",
                    status="retry",
                    attempted_at=now,
                    error_message="provider-secret-retry",
                ),
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel="native:1",
                    status="dead",
                    attempted_at=now,
                    error_message="provider-secret-failure",
                ),
            )
        )
        session.commit()
        eligible_first = min(triggers[1:], key=lambda trigger: trigger.id)
        remaining_backlog = next(
            trigger for trigger in triggers[1:] if trigger.id != eligible_first.id
        )
        first_tick_at = now + timedelta(seconds=59)

        with Session(engine, expire_on_commit=False) as first_tick:
            first = alerts_due.run_calendar_due_pass_in_session(
                first_tick, now=first_tick_at, limit=1
            )
            assert first == {"claimed": 1, "queued": 1}
            first_tick.commit()

        with Session(engine) as first_readback:
            locked = first_readback.get(CalendarReminderTrigger, triggers[0].id)
            queued = first_readback.get(CalendarReminderTrigger, eligible_first.id)
            backlog = first_readback.get(CalendarReminderTrigger, remaining_backlog.id)
            assert locked is not None and locked.state == "processing"
            assert locked.notification_id is None
            assert locked.lease_expires_at == (now + timedelta(seconds=60)).replace(
                tzinfo=None
            )
            assert queued is not None and queued.state == "queued"
            assert queued.notification_id is not None
            assert backlog is not None and backlog.state == "scheduled"
            assert backlog.notification_id is None
            queued_notification = first_readback.get(
                Notification, queued.notification_id
            )
            queued_link = first_readback.get(
                CalendarNotificationLink, queued.notification_id
            )
            assert queued_notification is not None
            assert queued_link is not None
            assert queued_link.notification_id == queued_notification.id
            assert queued_link.event_id == queued.event_id
            persisted_due_at = _as_utc(queued.due_at)
            measured_due_to_tick = first_tick_at - persisted_due_at
            assert measured_due_to_tick == timedelta(seconds=59)
            assert timedelta(0) <= measured_due_to_tick < timedelta(seconds=120)

        with Session(engine, expire_on_commit=False) as restarted:
            recovered = alerts_due.run_calendar_due_pass_in_session(
                restarted,
                now=now + timedelta(seconds=60),
                limit=1,
                include_diagnostics=True,
            )
            assert recovered["queued"] == 1
            assert recovered["recovered_leases"] == 1
            assert recovered["oldest_due_seconds"] == 60
            assert recovered["retry_attempts"] == 1
            assert recovered["failed_attempts"] == 1
            assert recovered["expired_triggers"] == 1
            serialized = json.dumps(recovered, sort_keys=True)
            assert "provider-secret" not in serialized
            assert "Must not appear" not in serialized
            assert all(trigger.id not in serialized for trigger in triggers)
            restarted.commit()

        with Session(engine) as restart_readback:
            recovered_trigger = restart_readback.get(
                CalendarReminderTrigger, triggers[0].id
            )
            backlog = restart_readback.get(
                CalendarReminderTrigger, remaining_backlog.id
            )
            assert recovered_trigger is not None
            assert recovered_trigger.state == "queued"
            assert recovered_trigger.notification_id is not None
            assert restart_readback.get(
                CalendarNotificationLink, recovered_trigger.notification_id
            ) is not None
            assert backlog is not None and backlog.state == "scheduled"
            assert backlog.notification_id is None
    finally:
        session.close()
        engine.dispose()


def test_real_wall_clock_due_pass_persists_bounded_lag_and_deduplicates(
    tmp_path: Path,
) -> None:
    fixture_clock = datetime.now(UTC)
    session, engine = _session(tmp_path)
    try:
        owner, member = _seed(session, now=fixture_clock)
        update_user_notification_settings(
            session,
            owner.id,
            "calendar",
            {
                "in_app_enabled": True,
                "browser_push_enabled": False,
                "native_push_enabled": False,
            },
        )
        preference = get_or_create_preferences(session, user=owner)
        synthetic_due_at = fixture_clock - timedelta(seconds=57)
        event = _event(
            session,
            member,
            event_id="ffffffff-ffff-ffff-ffff-ffffffffffff",
            start=synthetic_due_at + timedelta(minutes=15),
            rules=[
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ],
        )
        assert preference.upcoming is True
        assert materialize_event_triggers(
            session, event, [owner], None, now=fixture_clock
        ) == 1
        trigger = session.scalars(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.event_id == event.id
            )
        ).one()
        assert trigger.channels_json == '["in_app"]'
        assert _as_utc(trigger.due_at) == synthetic_due_at
        session.commit()
        trigger_id = trigger.id
        session.close()

        pass_started_at = datetime.now(UTC)
        with Session(engine, expire_on_commit=False) as due_session:
            result = alerts_due.run_calendar_due_pass_in_session(
                due_session, limit=10
            )
            assert result == {"claimed": 1, "queued": 1}
            due_session.commit()
        commit_observed_at = datetime.now(UTC)

        with Session(engine) as readback:
            persisted_trigger = readback.get(CalendarReminderTrigger, trigger_id)
            assert persisted_trigger is not None
            assert persisted_trigger.state == "queued"
            assert persisted_trigger.notification_id is not None
            notification = readback.get(
                Notification, persisted_trigger.notification_id
            )
            link = readback.get(
                CalendarNotificationLink, persisted_trigger.notification_id
            )
            assert notification is not None
            assert link is not None
            assert link.notification_id == notification.id
            assert link.event_id == event.id
            assert link.user_id == owner.id
            assert len(readback.scalars(select(CalendarNotificationLink)).all()) == 1

            persisted_due_at = _as_utc(persisted_trigger.due_at)
            synthetic_initial_age = pass_started_at - persisted_due_at
            measured_processing_time = commit_observed_at - pass_started_at
            database_due_to_notification = (
                _as_utc(notification.created_at) - persisted_due_at
            )
            observed_due_to_commit = commit_observed_at - persisted_due_at
            assert timedelta(seconds=55) <= synthetic_initial_age < timedelta(
                seconds=90
            )
            assert timedelta(0) <= measured_processing_time < timedelta(seconds=120)
            assert timedelta(0) <= database_due_to_notification < timedelta(
                seconds=120
            )
            assert timedelta(0) <= observed_due_to_commit < timedelta(seconds=120)
            notification_id = notification.id

        with Session(engine) as next_tick:
            assert alerts_due.run_calendar_due_pass_in_session(
                next_tick, limit=10
            ) == {}
            next_tick.commit()

        with Session(engine) as final_readback:
            persisted_trigger = final_readback.get(
                CalendarReminderTrigger, trigger_id
            )
            assert persisted_trigger is not None
            assert persisted_trigger.notification_id == notification_id
            assert len(final_readback.scalars(select(Notification)).all()) == 1
            assert len(
                final_readback.scalars(select(CalendarNotificationLink)).all()
            ) == 1
    finally:
        session.close()
        engine.dispose()
