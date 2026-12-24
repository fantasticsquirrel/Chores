from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json

from sqlalchemy import select

from app.config import get_settings
from app.models.calendar import CalendarMember
from app.models.calendar_alerts import CalendarReminderPreference, CalendarReminderTrigger
from app.models.notifications import NotificationPreference
from app.services.calendar.alerts import materialize_event_triggers
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.reminder_actions import snooze_reminder_no_commit
from app.services.direct_alerts import build_direct_alert_snapshot

from test_direct_alert_snapshot import NOW, _seed, _session


def _calendar_settings(session, user_id: int, **updates: object) -> None:
    row = session.get(NotificationPreference, (user_id, "calendar"))
    assert row is not None
    settings = json.loads(row.settings_json)
    settings.update(updates)
    row.settings_json = json.dumps(settings)


def test_real_native_rule_lifecycle_realerts_only_after_real_snooze(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("NATIVE_PUSH_ENABLED", "false")
    get_settings.cache_clear()
    assert get_settings().native_push_enabled is False
    session = _session(tmp_path)
    try:
        user, auth_session, event = _seed(session)
        event.start_utc = NOW + timedelta(minutes=30)
        event.end_utc = NOW + timedelta(hours=1, minutes=30)
        event.start_local = "2026-12-23T12:30"
        event.end_local = "2026-12-23T13:30"
        event.reminder_rules_json = json.dumps(
            [
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["native_push"],
                }
            ]
        )
        session.flush()

        assert materialize_event_triggers(
            session, event, [user], None, now=NOW
        ) == 1
        trigger = session.scalars(select(CalendarReminderTrigger)).one()
        assert trigger.state == "scheduled"
        assert trigger.channels_json == '["native_push"]'

        scheduled = build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=NOW
        )
        assert len(scheduled.alerts) == 1
        original_key = scheduled.alerts[0].key

        first_due = NOW + timedelta(minutes=16)
        counts = run_calendar_due_pass_in_session(session, now=first_due)
        assert counts["queued"] == 1
        trigger = session.get(CalendarReminderTrigger, trigger.id)
        assert trigger is not None and trigger.state == "queued"
        first_notification_id = trigger.notification_id
        queued = build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=first_due
        )
        assert [alert.key for alert in queued.alerts] == [original_key]

        snoozed_until = NOW + timedelta(minutes=25)
        snooze_reminder_no_commit(
            session,
            user=user,
            reminder_id=trigger.id,
            until=snoozed_until,
            now=first_due,
        )
        snoozed = build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=first_due
        )
        assert len(snoozed.alerts) == 1
        snooze_key = snoozed.alerts[0].key
        assert snooze_key != original_key
        assert snoozed.alerts[0].due_ms == int(snoozed_until.timestamp() * 1000)

        second_due = snoozed_until + timedelta(minutes=1)
        counts = run_calendar_due_pass_in_session(session, now=second_due)
        assert counts["queued"] == 1
        trigger = session.get(CalendarReminderTrigger, trigger.id)
        assert trigger is not None and trigger.state == "queued"
        assert trigger.notification_id != first_notification_id
        requeued = build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=second_due
        )
        assert [alert.key for alert in requeued.alerts] == [snooze_key]
    finally:
        get_settings.cache_clear()
        session.close()
        session.bind.dispose()


def test_inbox_only_rule_never_projects_native_and_cancelled_event_disappears(
    tmp_path,
) -> None:
    session = _session(tmp_path)
    try:
        user, auth_session, event = _seed(session)
        event.start_utc = NOW + timedelta(minutes=30)
        event.end_utc = NOW + timedelta(hours=1, minutes=30)
        event.start_local = "2026-12-23T12:30"
        event.end_local = "2026-12-23T13:30"
        event.reminder_rules_json = json.dumps(
            [
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ]
        )
        session.flush()
        assert materialize_event_triggers(
            session, event, [user], None, now=NOW
        ) == 1
        assert build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=NOW
        ).alerts == []

        trigger = session.scalars(select(CalendarReminderTrigger)).one()
        trigger.channels_json = '["native_push"]'
        session.flush()
        assert len(
            build_direct_alert_snapshot(
                session, user=user, auth_session=auth_session, now=NOW
            ).alerts
        ) == 1
        event.status = "cancelled"
        session.flush()
        assert build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=NOW
        ).alerts == []

        event.status = "confirmed"
        member = session.scalar(
            select(CalendarMember).where(CalendarMember.user_id == user.id)
        )
        assert member is not None
        member.active_until = NOW.date()
        session.flush()
        assert build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=NOW
        ).alerts == []
    finally:
        session.close()
        session.bind.dispose()


def test_overdue_quiet_alert_waits_for_stable_resume_and_expiry_stops_at_next_quiet(
    tmp_path,
) -> None:
    session = _session(tmp_path)
    try:
        user, auth_session, event = _seed(session)
        preference = session.get(CalendarReminderPreference, user.id)
        assert preference is not None
        preference.quiet_enabled = True
        preference.quiet_start = "21:00"
        preference.quiet_end = "07:00"
        preference.quiet_timezone = "America/New_York"
        _calendar_settings(
            session,
            user.id,
            quiet_hours_enabled=True,
            quiet_hours_start="21:00",
            quiet_hours_end="07:00",
            quiet_hours_timezone="America/New_York",
        )
        event.start_utc = datetime(2027, 3, 15, 3, tzinfo=UTC)
        event.end_utc = datetime(2027, 3, 15, 8, tzinfo=UTC)
        event.start_local = "2027-03-14T23:00"
        event.end_local = "2027-03-15T04:00"
        event.version = 4
        session.add(
            CalendarReminderTrigger(
                household_id=1,
                user_id=1,
                event_id=event.id,
                kind="upcoming",
                channels_json='["native_push"]',
                logical_key="calendar:dst-overdue",
                due_at=datetime(2027, 3, 15, 0, 30),
                expires_at=datetime(2027, 3, 15, 12),
                event_version=4,
                rule_revision=preference.version,
                state="scheduled",
            )
        )
        session.flush()

        first_poll = datetime(2027, 3, 15, 2, 0, tzinfo=UTC)  # 22:00 EDT
        second_poll = first_poll + timedelta(hours=2)
        first = build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=first_poll
        )
        second = build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=second_poll
        )
        expected_resume = datetime(2027, 3, 15, 11, tzinfo=UTC)  # 07:00 EDT
        assert first.alerts[0].due_ms == int(expected_resume.timestamp() * 1000)
        assert second.alerts[0].due_ms == first.alerts[0].due_ms

        trigger = session.scalars(select(CalendarReminderTrigger)).one()
        trigger.due_at = datetime(2027, 3, 16, 0, 30)  # 20:30 EDT
        trigger.expires_at = datetime(2027, 3, 16, 12)
        session.flush()
        before_quiet = build_direct_alert_snapshot(
            session,
            user=user,
            auth_session=auth_session,
            now=datetime(2027, 3, 15, 23, tzinfo=UTC),
        )
        next_quiet_start = datetime(2027, 3, 16, 1, tzinfo=UTC)  # 21:00 EDT
        assert before_quiet.alerts[0].expires_ms == int(
            next_quiet_start.timestamp() * 1000
        )
    finally:
        session.close()
        session.bind.dispose()


def test_disabled_user_has_empty_read_only_projection(tmp_path) -> None:
    session = _session(tmp_path)
    try:
        user, auth_session, _ = _seed(session)
        user.active = False
        session.flush()
        session.expire_all()
        before = (len(session.new), len(session.dirty), len(session.deleted))
        snapshot = build_direct_alert_snapshot(
            session, user=user, auth_session=auth_session, now=NOW
        )
        after = (len(session.new), len(session.dirty), len(session.deleted))
        assert snapshot.enabled == []
        assert snapshot.alerts == []
        assert before == after == (0, 0, 0)
    finally:
        session.close()
        session.bind.dispose()
