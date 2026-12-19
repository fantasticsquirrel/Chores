from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.api.calendar_alerts import (
    dismiss_reminder as dismiss_reminder_api,
    reminder_preferences,
    snooze_reminder as snooze_reminder_api,
    update_reminder_preferences,
)
from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarEventTransportLeg,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.models.modules import HouseholdModuleAccess, UserModuleAccess
from app.models.notifications import Notification, NotificationDeliveryAttempt, NotificationPreference
from app.schemas.calendar_alerts import (
    CalendarReminderPreferenceUpdate,
    CalendarReminderPreferencesResponse,
    CalendarReminderDismiss,
    CalendarReminderSnooze,
    ReminderRuleSchema,
)
from app.schemas.calendar import EventWrite
from app.services.calendar.alert_materialization import refresh_due_window_no_commit
from app.services.calendar.alert_preferences import apply_preference_changes, get_or_create_preferences
from app.services.calendar.alerts import materialize_event_triggers, reminder_event_users
from app.services.calendar.alerts_due import claim_due_trigger_ids, run_calendar_due_pass_in_session
from app.services.calendar.event_write_support import safe_event_times
from app.services.calendar.reminder_actions import ReminderNotFound, dismiss_reminder_no_commit, snooze_reminder_no_commit
from app.services.modules import ModuleService

_ = ALL_MODELS


@pytest.fixture
def session(tmp_path: Path):
    database = create_engine(f"sqlite:///{tmp_path / 'calendar-alert-integration.db'}", future=True)
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(database, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(database)
    with Session(database, autoflush=False, expire_on_commit=False) as value:
        yield value
    database.dispose()


def _seed(session: Session) -> tuple[User, User, CalendarMember, CalendarMember]:
    household = Household(id=1, name="Home", timezone="America/Chicago", owner_user_id=1)
    owner = User(
        id=1, household_id=1, email="owner@example.test", password_hash="unused",
        role=UserRole.PARENT_ADMIN, active=True,
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    other = User(
        id=2, household_id=1, email="other@example.test", password_hash="unused",
        role=UserRole.PARENT, active=True,
        created_at=datetime(2026, 1, 2, tzinfo=UTC),
    )
    session.add(household)
    session.flush()
    session.add_all((owner, other))
    session.flush()
    ModuleService().ensure_catalog(session)
    session.add(HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True))
    owner_member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111", household_id=1, kind="parent",
        user_id=1, child_id=None, display_name="Owner", accent="#123456",
    )
    other_member = CalendarMember(
        id="22222222-2222-2222-2222-222222222222", household_id=1, kind="parent",
        user_id=2, child_id=None, display_name="Other", accent="#654321",
    )
    session.add_all((owner_member, other_member))
    session.flush()
    # Exercise SQLite's persisted datetime representation consistently rather
    # than mixing newly assigned aware values with later database-loaded rows.
    session.refresh(owner)
    session.refresh(other)
    return owner, other, owner_member, other_member


def _event(
    session: Session,
    owner_member: CalendarMember,
    *,
    event_id: str,
    start: datetime,
    reminder_rules: list[dict] | None = None,
    tags: list[str] | None = None,
    all_day: bool = False,
) -> CalendarEvent:
    if all_day:
        timezone = "America/Chicago"
        local_start_date = start.astimezone(ZoneInfo(timezone)).date()
        event_write = EventWrite.model_validate({
            "title": "Private title",
            "scope": "family",
            "time": {
                "all_day": True,
                "start": local_start_date,
                "end": local_start_date + timedelta(days=1),
                "timezone": timezone,
            },
        })
        start_local, end_local, start_utc, end_utc, _, _ = safe_event_times(event_write)
    else:
        start_local = start.astimezone(UTC).strftime("%Y-%m-%dT%H:%M")
        end_local = (start + timedelta(hours=1)).astimezone(UTC).strftime("%Y-%m-%dT%H:%M")
        start_utc = start
        end_utc = start + timedelta(hours=1)
    event = CalendarEvent(
        id=event_id, household_id=1,
        created_by_member_id=owner_member.id, organizer_member_id=owner_member.id,
        scope="family", title="Private title", status="confirmed", busy_mode="busy",
        all_day=all_day, start_local=start_local, end_local=end_local,
        timezone="America/Chicago", start_utc=start_utc, end_utc=end_utc,
        reminder_rules_json=json.dumps(reminder_rules or []), tags_json=json.dumps(tags or []),
        version=1, screen_mode="hidden",
    )
    session.add(event)
    session.flush()
    return event


def _participate(session: Session, event: CalendarEvent, member: CalendarMember) -> None:
    session.add(CalendarEventParticipant(
        event_id=event.id, member_id=member.id, household_id=1,
        role="required", response="going",
    ))
    session.flush()


def _set_rules(session: Session, user: User, **changes: object) -> None:
    preference = get_or_create_preferences(session, user=user)
    from app.schemas.calendar_alerts import CalendarReminderPreferenceChanges

    apply_preference_changes(
        session,
        user=user,
        expected_version=preference.version,
        changes=CalendarReminderPreferenceChanges.model_validate(changes),
    )


def test_personal_event_rules_do_not_override_other_recipients_and_none_suppresses(session: Session) -> None:
    owner, other, owner_member, other_member = _seed(session)
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    event = _event(
        session,
        owner_member,
        event_id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        start=now + timedelta(hours=3),
        reminder_rules=[{"kind": "none", "channels": ["in_app"]}],
        tags=["school"],
    )
    event.created_at = now
    event.updated_at = now
    _participate(session, event, other_member)
    _set_rules(
        session,
        other,
        default_timed_rules=[{"kind": "offset", "amount": 15, "unit": "minutes", "channels": ["in_app"]}],
        categories=[{"tag": "school", "rules": [{"kind": "offset", "amount": 45, "unit": "minutes", "channels": ["in_app"]}]}],
    )
    # Keep this synthetic preference revision on the same fixed timeline as
    # the event and materialization instant.
    get_or_create_preferences(session, user=other).updated_at = now

    users = reminder_event_users(session, event)
    assert {user.id for user in users} == {owner.id, other.id}
    assert materialize_event_triggers(session, event, users, None, now=now) == 1
    trigger = session.scalars(select(CalendarReminderTrigger)).one()
    assert trigger.user_id == other.id
    assert trigger.due_at == (event.start_utc - timedelta(minutes=45)).replace(tzinfo=None)


def test_time_to_leave_is_driver_specific_and_all_day_clock_is_dst_safe(session: Session) -> None:
    owner, other, owner_member, other_member = _seed(session)
    now = datetime(2027, 3, 10, 12, tzinfo=UTC)
    event = _event(
        session,
        owner_member,
        event_id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        start=datetime(2027, 3, 14, 15, tzinfo=UTC),
        reminder_rules=[{"kind": "time_to_leave", "channels": ["in_app"]}],
    )
    _participate(session, event, other_member)
    _set_rules(
        session,
        other,
        default_timed_rules=[{"kind": "time_to_leave", "channels": ["in_app"]}],
    )
    session.add(CalendarEventTransportLeg(
        event_id=event.id, household_id=1, driver_member_id=owner_member.id,
        kind="dropoff", start_local="2027-03-14T08:30", end_local="2027-03-14T09:00",
        timezone="America/Chicago", offset_choice="earlier", resource_ids_json="[]",
    ))
    session.flush()
    assert materialize_event_triggers(session, event, [owner, other], None, now=now) == 1
    trigger = session.scalars(select(CalendarReminderTrigger)).one()
    assert trigger.user_id == owner.id
    assert trigger.due_at == datetime(2027, 3, 14, 13, 30)

    all_day = _event(
        session,
        owner_member,
        event_id="cccccccc-cccc-cccc-cccc-cccccccccccc",
        start=datetime(2027, 11, 7, 5, tzinfo=UTC),
        all_day=True,
    )
    assert all_day.start_local == "2027-11-07"
    assert all_day.end_local == "2027-11-08"
    assert all_day.start_utc == datetime(2027, 11, 7, 5, tzinfo=UTC)
    assert all_day.end_utc == datetime(2027, 11, 8, 6, tzinfo=UTC)
    assert all_day.end_utc - all_day.start_utc == timedelta(hours=25)
    assert materialize_event_triggers(
        session, all_day, [owner], None, now=datetime(2027, 11, 1, tzinfo=UTC)
    ) == 1
    all_day_trigger = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.event_id == all_day.id
    )).one()
    assert all_day_trigger.due_at == datetime(2027, 11, 6, 23, 0)

    spring_all_day = _event(
        session,
        owner_member,
        event_id="cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcdcdcd",
        start=datetime(2027, 3, 14, 6, tzinfo=UTC),
        all_day=True,
    )
    assert spring_all_day.start_local == "2027-03-14"
    assert spring_all_day.end_local == "2027-03-15"
    assert spring_all_day.start_utc == datetime(2027, 3, 14, 6, tzinfo=UTC)
    assert spring_all_day.end_utc == datetime(2027, 3, 15, 5, tzinfo=UTC)
    assert spring_all_day.end_utc - spring_all_day.start_utc == timedelta(hours=23)
    assert materialize_event_triggers(
        session, spring_all_day, [owner], None, now=datetime(2027, 3, 1, tzinfo=UTC)
    ) == 1
    spring_trigger = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.event_id == spring_all_day.id
    )).one()
    assert spring_trigger.due_at == datetime(2027, 3, 14, 0, 0)


def test_injected_horizon_and_refresh_cursor_process_later_events(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime(2032, 1, 1, 12, tzinfo=UTC)
    _set_rules(
        session,
        owner,
        default_timed_rules=[{"kind": "offset", "amount": 52, "unit": "weeks", "channels": ["in_app"]}],
    )
    long_lead = _event(
        session,
        owner_member,
        event_id="00000000-0000-0000-0000-000000000001",
        start=now + timedelta(days=390),
    )
    for index in range(2, 5):
        _event(
            session,
            owner_member,
            event_id=f"00000000-0000-0000-0000-{index:012d}",
            start=now + timedelta(days=390, minutes=index),
        )

    processed = [refresh_due_window_no_commit(session, now=now, limit=1) for _ in range(4)]
    assert processed == [1, 1, 1, 1]
    event_ids = set(session.scalars(select(CalendarReminderTrigger.event_id)).all())
    assert len(event_ids) == 4
    assert long_lead.id in event_ids
    assert all(
        now.replace(tzinfo=None) <= due <= (now + timedelta(days=45)).replace(tzinfo=None)
        for due in session.scalars(select(CalendarReminderTrigger.due_at)).all()
    )


def test_moved_and_cancelled_occurrences_keep_stable_identity_without_override_duplicates(session: Session) -> None:
    _, _, owner_member, _ = _seed(session)
    now = datetime(2030, 1, 1, tzinfo=UTC)
    root = _event(
        session,
        owner_member,
        event_id="12121212-1212-1212-1212-121212121212",
        start=datetime(2030, 1, 2, 10, tzinfo=UTC),
    )
    root.timezone = "UTC"
    root.recurrence_json = json.dumps({
        "frequency": "daily", "interval": 1, "weekdays": [], "month_days": [], "months": [],
        "end": {"kind": "after_count", "count": 3}, "nonexistent_time": "skip",
        "ambiguous_time": "earlier", "short_month": "skip", "leap_day": "leap_years_only",
        "excluded_dates": [], "additional_dates": [],
    })
    override = _event(
        session,
        owner_member,
        event_id="34343434-3434-3434-3434-343434343434",
        start=datetime(2030, 1, 4, 12, tzinfo=UTC),
        reminder_rules=[{
            "kind": "offset", "amount": 30, "unit": "minutes", "channels": ["in_app"],
        }],
    )
    override.timezone = "UTC"
    override.series_parent_id = root.id
    session.add_all((
        CalendarRecurrenceException(
            event_id=root.id, household_id=1,
            original_occurrence_key="2030-01-03T10:00", action="cancel",
        ),
        CalendarRecurrenceException(
            event_id=root.id, household_id=1,
            original_occurrence_key="2030-01-04T10:00", action="override",
            override_event_id=override.id,
        ),
    ))
    session.flush()

    assert refresh_due_window_no_commit(session, now=now, limit=10) == 2
    assert refresh_due_window_no_commit(session, now=now, limit=10) == 0
    triggers = session.scalars(select(CalendarReminderTrigger).order_by(CalendarReminderTrigger.due_at)).all()
    assert {row.event_id for row in triggers} == {root.id}
    assert [row.original_occurrence_key for row in triggers] == [
        "2030-01-02T10:00", "2030-01-04T10:00",
    ]
    assert triggers[1].due_at == datetime(2030, 1, 4, 11, 30)
    result = run_calendar_due_pass_in_session(
        session, now=datetime(2030, 1, 4, 11, 30, tzinfo=UTC), limit=10
    )
    assert result["expired"] == 1
    assert result["queued"] == 1
    link = session.scalars(select(CalendarNotificationLink)).one()
    assert link.event_id == root.id
    assert link.original_occurrence_key == "2030-01-04T10:00"


def test_rule_change_invalidates_obsolete_trigger_and_materializes_five_new_offsets(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime(2031, 5, 1, 12, tzinfo=UTC)
    event = _event(
        session,
        owner_member,
        event_id="56565656-5656-5656-5656-565656565656",
        start=now + timedelta(hours=8),
    )
    assert materialize_event_triggers(session, event, [owner], None, now=now) == 1
    old = session.scalars(select(CalendarReminderTrigger)).one()
    _set_rules(
        session,
        owner,
        default_timed_rules=[
            {"kind": "offset", "amount": amount, "unit": "minutes", "channels": ["in_app"]}
            for amount in (5, 10, 20, 30, 60)
        ],
    )
    assert old.state == "invalidated"
    assert refresh_due_window_no_commit(session, now=now, limit=10) == 5
    current = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.state == "scheduled"
    )).all()
    assert len(current) == 5
    assert len({row.due_at for row in current}) == 5


def test_quiet_hours_keep_inbox_and_defer_only_opted_in_push(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime(2026, 12, 19, 4, 0, tzinfo=UTC)  # 22:00 previous day in Chicago.
    _set_rules(
        session,
        owner,
        browser_push_state="enabled",
        native_push_state="disabled",
        default_timed_rules=[{
            "kind": "offset", "amount": 10, "unit": "hours",
            "channels": ["in_app", "browser_push", "native_push"],
        }],
    )
    session.add(NotificationPreference(
        user_id=owner.id,
        module_key="calendar",
        settings_json=json.dumps({
            "in_app_enabled": True,
            "browser_push_enabled": True,
            "native_push_enabled": False,
            "quiet_hours_enabled": True,
            "quiet_hours_start": "21:00",
            "quiet_hours_end": "07:00",
            "quiet_hours_timezone": "America/Chicago",
        }),
        updated_at=now,
    ))
    event = _event(
        session,
        owner_member,
        event_id="dddddddd-dddd-dddd-dddd-dddddddddddd",
        start=now + timedelta(hours=10),
    )
    # Keep persisted revisions on the same historical clock as this quiet-hours
    # scenario; production intentionally rejects reminders established later.
    event.created_at = now
    event.updated_at = now
    get_or_create_preferences(session, user=owner).updated_at = now
    session.flush()
    assert materialize_event_triggers(session, event, [owner], None, now=now) == 1
    result = run_calendar_due_pass_in_session(session, now=now, limit=10)
    assert result["queued"] == 1
    notification = session.scalars(select(Notification)).one()
    assert notification.in_app_visible is True
    assert session.scalars(select(NotificationDeliveryAttempt)).all() == []
    deferred = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.state == "scheduled"
    )).one()
    assert json.loads(deferred.channels_json) == ["browser_push"]
    assert deferred.due_at == datetime(2026, 12, 19, 13, 0)
    assert materialize_event_triggers(session, event, [owner], None, now=now) == 0
    assert run_calendar_due_pass_in_session(session, now=now, limit=10).get("queued", 0) == 0
    assert len(session.scalars(select(Notification)).all()) == 1
    assert len(session.scalars(select(CalendarReminderTrigger)).all()) == 2
    visible_trigger = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.state == "queued"
    )).one()
    with pytest.raises(ReminderNotFound):
        dismiss_reminder_no_commit(
            session,
            user=owner,
            reminder_id=visible_trigger.id,
            mute_series=False,
            now=visible_trigger.expires_at,
        )
    assert visible_trigger.state == "queued"
    dismiss_reminder_no_commit(
        session,
        user=owner,
        reminder_id=visible_trigger.id,
        mute_series=False,
        now=now,
    )
    assert deferred.state == "invalidated"


def test_reminder_due_before_event_and_settings_revision_is_not_backfilled(
    session: Session,
) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime(2026, 12, 19, 16, 0, tzinfo=UTC)  # 10:00 in Chicago.
    _set_rules(
        session,
        owner,
        default_timed_rules=[{
            "kind": "offset", "amount": 10, "unit": "minutes",
            "channels": ["in_app"],
        }],
    )
    event = _event(
        session,
        owner_member,
        event_id="dededede-dede-dede-dede-dededededede",
        start=now - timedelta(minutes=10),
    )
    reminder_due = now - timedelta(minutes=20)
    event.created_at = now
    event.updated_at = now
    preference = get_or_create_preferences(session, user=owner)
    preference.updated_at = now
    session.flush()
    session.refresh(event)
    session.refresh(preference)

    reminder_due_db = reminder_due.replace(tzinfo=None)
    assert reminder_due_db < event.created_at
    assert reminder_due_db < preference.updated_at
    assert materialize_event_triggers(session, event, [owner], None, now=now) == 0
    assert session.scalars(select(CalendarReminderTrigger)).all() == []


def test_digest_refresh_is_fair_and_materializes_only_opted_in_users(session: Session) -> None:
    owner, other, _, _ = _seed(session)
    session.add(Household(id=2, name="Later home", timezone="America/Chicago", owner_user_id=3))
    session.flush()
    later_household_user = User(
        id=3, household_id=2, email="later@example.test", password_hash="unused",
        role=UserRole.PARENT_ADMIN, active=True,
        created_at=datetime(2026, 1, 3, tzinfo=UTC),
    )
    session.add(later_household_user)
    session.flush()
    session.add(HouseholdModuleAccess(household_id=2, module_key="calendar", enabled=True))
    session.flush()
    for user in (owner, other, later_household_user):
        _set_rules(session, user, morning_digest=True, weekly_digest=True)
    now = datetime(2026, 12, 21, 13, 30, tzinfo=UTC)  # Monday 07:30 in Chicago.

    for _ in range(6):
        run_calendar_due_pass_in_session(session, now=now, limit=1)
    notifications = session.scalars(select(Notification).order_by(Notification.id)).all()
    assert len(notifications) == 6
    assert {row.user_id for row in notifications} == {
        owner.id, other.id, later_household_user.id,
    }
    assert {row.category for row in notifications} == {"morning_digest", "weekly_digest"}
    assert run_calendar_due_pass_in_session(session, now=now, limit=10).get("queued", 0) == 0


def test_revoked_module_access_creates_no_inbox_or_delivery_attempt(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(
        session,
        owner_member,
        event_id="78787878-7878-7878-7878-787878787878",
        start=now + timedelta(minutes=15),
    )
    materialize_event_triggers(session, event, [owner], None, now=now)
    session.add(UserModuleAccess(
        user_id=owner.id, module_key="calendar", can_view=False, can_manage=False,
    ))
    session.flush()
    trigger = session.scalars(select(CalendarReminderTrigger)).one()
    with pytest.raises(HTTPException) as error:
        dismiss_reminder_api(
            CalendarReminderDismiss(operation_id="revoked-dismiss", mute_series=False),
            reminder_id=trigger.id,
            session=session,
            user=owner,
        )
    assert error.value.status_code == 404
    result = run_calendar_due_pass_in_session(session, now=now, limit=10)
    assert result["invalidated"] == 1
    assert session.scalars(select(Notification)).all() == []
    assert session.scalars(select(NotificationDeliveryAttempt)).all() == []


def test_stale_reminder_actions_and_next_alert_fail_closed(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(
        session,
        owner_member,
        event_id="eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
        start=now + timedelta(hours=1),
    )
    materialize_event_triggers(session, event, [owner], None, now=now)
    trigger = session.scalars(select(CalendarReminderTrigger)).one()
    event.status = "cancelled"
    session.flush()

    with pytest.raises(ReminderNotFound):
        snooze_reminder_no_commit(
            session, user=owner, reminder_id=trigger.id,
            until=now + timedelta(minutes=10), now=now,
        )
    with pytest.raises(ReminderNotFound):
        dismiss_reminder_no_commit(session, user=owner, reminder_id=trigger.id, mute_series=False)
    with pytest.raises(HTTPException) as snooze_error:
        snooze_reminder_api(
            CalendarReminderSnooze(
                operation_id="stale-snooze", until=now + timedelta(minutes=10)
            ),
            reminder_id=trigger.id,
            session=session,
            user=owner,
        )
    assert snooze_error.value.status_code == 404
    response = reminder_preferences(session=session, user=owner)
    assert response.get("next_alert") is None


def test_next_alert_is_utc_and_uses_effective_channel_state(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(
        session,
        owner_member,
        event_id="90909090-9090-9090-9090-909090909090",
        start=now + timedelta(hours=1),
    )
    materialize_event_triggers(session, event, [owner], None, now=now)
    response = reminder_preferences(session=session, user=owner)
    validated = CalendarReminderPreferencesResponse.model_validate(response)
    assert validated.next_alert is not None
    assert validated.next_alert.state == "enabled"
    assert validated.model_dump_json().count("Z") >= 1


def test_snooze_redelivers_once_with_a_new_due_action(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(
        session,
        owner_member,
        event_id="ffffffff-ffff-ffff-ffff-ffffffffffff",
        start=now + timedelta(minutes=15),
    )
    materialize_event_triggers(session, event, [owner], None, now=now)
    trigger = session.scalars(select(CalendarReminderTrigger)).one()
    assert run_calendar_due_pass_in_session(session, now=now, limit=10)["queued"] == 1
    first_notification_id = trigger.notification_id

    snooze_reminder_no_commit(
        session,
        user=owner,
        reminder_id=trigger.id,
        until=now + timedelta(minutes=5),
        now=now,
    )
    assert run_calendar_due_pass_in_session(session, now=now + timedelta(minutes=5), limit=10)["queued"] == 1
    assert trigger.notification_id != first_notification_id
    assert len(session.scalars(select(Notification)).all()) == 2
    assert run_calendar_due_pass_in_session(
        session, now=now + timedelta(minutes=5), limit=10
    ).get("queued", 0) == 0
    assert len(session.scalars(select(Notification)).all()) == 2


def test_stale_competing_claim_loses_and_expired_lease_recovers_once(session: Session) -> None:
    owner, _, owner_member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(
        session,
        owner_member,
        event_id="abababab-abab-abab-abab-abababababab",
        start=now + timedelta(minutes=15),
    )
    materialize_event_triggers(session, event, [owner], None, now=now)
    trigger_id = session.scalars(select(CalendarReminderTrigger.id)).one()
    engine = session.get_bind()
    session.commit()

    with Session(engine, expire_on_commit=False) as first:
        won, _ = claim_due_trigger_ids(
            first,
            trigger_ids=[trigger_id],
            clock=now.replace(tzinfo=None),
            lease_seconds=30,
        )
        assert won == [trigger_id]
        first.commit()
    with Session(engine, expire_on_commit=False) as competitor:
        lost, _ = claim_due_trigger_ids(
            competitor,
            trigger_ids=[trigger_id],
            clock=now.replace(tzinfo=None),
            lease_seconds=30,
        )
        assert lost == []
        competitor.commit()
    with Session(engine, expire_on_commit=False) as recovery:
        result = run_calendar_due_pass_in_session(
            recovery, now=now + timedelta(seconds=31), limit=10, lease_seconds=30
        )
        assert result["queued"] == 1
        recovery.commit()
    with Session(engine) as verify:
        assert len(verify.scalars(select(Notification)).all()) == 1
        assert run_calendar_due_pass_in_session(
            verify, now=now + timedelta(seconds=31), limit=10, lease_seconds=30
        ).get("queued", 0) == 0


def test_preference_patch_preserves_disabled_inbox_and_channel_separation(session: Session) -> None:
    owner, _, _, _ = _seed(session)
    preference = get_or_create_preferences(session, user=owner)
    session.add(NotificationPreference(
        user_id=owner.id,
        module_key="calendar",
        settings_json=json.dumps({
            "in_app_enabled": False,
            "browser_push_enabled": False,
            "native_push_enabled": False,
        }),
        updated_at=datetime.now(UTC),
    ))
    payload = CalendarReminderPreferenceUpdate.model_validate({
        "operation_id": "enable-browser-only",
        "expected_version": preference.version,
        "changes": {"browser_push_state": "enabled", "native_push_state": "disabled"},
    })
    response = update_reminder_preferences(payload, session=session, user=owner)
    settings = json.loads(session.get(NotificationPreference, (owner.id, "calendar")).settings_json)
    assert settings["in_app_enabled"] is False
    assert settings["browser_push_enabled"] is True
    assert settings["native_push_enabled"] is False
    states = {item["channel"]: item["state"] for item in response["result"]["channel_states"]}
    assert states == {
        "in_app": "disabled", "browser_push": "enabled", "native_push": "disabled",
    }


@pytest.mark.parametrize(
    ("amount", "unit"),
    ((525601, "minutes"), (8761, "hours"), (366, "days"), (53, "weeks")),
)
def test_offset_units_are_limited_to_one_year(amount: int, unit: str) -> None:
    with pytest.raises(ValidationError):
        ReminderRuleSchema.model_validate({
            "kind": "offset", "amount": amount, "unit": unit, "channels": ["in_app"],
        })


def test_timer_has_calendar_first_run_and_bounded_jitter() -> None:
    timer = (Path(__file__).parents[2] / "ops/systemd/chore-tracker-calendar-alerts.timer").read_text()
    assert "OnCalendar=*-*-* *:*:00" in timer
    assert "Persistent=true" in timer
    assert "AccuracySec=1s" in timer
    assert "RandomizedDelaySec=5s" in timer
    assert "OnUnitActiveSec" not in timer
