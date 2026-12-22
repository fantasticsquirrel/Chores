from __future__ import annotations

from datetime import UTC, datetime, timedelta
import importlib.util
import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import CalendarEvent, CalendarMember
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderMute, CalendarReminderTrigger
from app.models.calendar_requests import CalendarRequest
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.notifications import Notification
from app.models.modules import HouseholdModuleAccess
from app.services.calendar.alert_authorization import authorized_link_metadata
from app.services.calendar.alert_authorization import active_calendar_user
from app.services.calendar.access import can_view_event
from app.services.calendar.alerts import CalendarChange, invalidate_calendar_alerts, record_event_change, record_request_outcome
from app.services.calendar.alert_materialization import refresh_due_window_no_commit
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.alert_preferences import apply_preference_changes, get_or_create_preferences, pack_preferences
from app.services.calendar.reminder_actions import (
    ReminderNotFound,
    dismiss_reminder_no_commit,
    snooze_reminder_no_commit,
)
from app.schemas.calendar_alerts import CalendarReminderPreferenceChanges
from app.services.notification_preferences import (
    DEFAULT_CHORE_NOTIFICATION_SETTINGS,
    get_user_notification_settings,
    notification_channel_enabled,
    quiet_hours_end,
)
from app.services.notification_push import generic_push_payload
from app.services.modules import ModuleService
from app.api.notifications import get_my_notification, list_my_notifications

_ = ALL_MODELS


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    path = tmp_path_factory.mktemp("calendar-alerts") / "alerts.db"
    value = create_engine(f"sqlite:///{path}", future=True)
    from sqlalchemy import event

    event.listen(value, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(value)
    yield value
    value.dispose()


@pytest.fixture
def session(engine):
    connection = engine.connect()
    transaction = connection.begin()
    value = Session(bind=connection, autoflush=False, expire_on_commit=False)
    yield value
    value.close()
    transaction.rollback()
    connection.close()


def _seed(session: Session, *, with_child: bool = False):
    household = Household(id=1, name="Home", timezone="Europe/Berlin", owner_user_id=1)
    parent = User(
        id=1, household_id=1, email="parent@example.test", password_hash="unused",
        role=UserRole.PARENT_ADMIN, active=True,
    )
    session.add(household)
    session.flush()
    session.add(parent)
    session.flush()
    ModuleService().ensure_catalog(session)
    session.add(HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True))
    parent_member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111", household_id=1, kind="parent",
        user_id=1, child_id=None, display_name="Parent", accent="#123456",
    )
    session.add(parent_member)
    child_user = None
    if with_child:
        child = Child(id=1, household_id=1, name="Child", active=True)
        session.add(child)
        session.flush()
        child_user = User(
            id=2, household_id=1, email="child@example.test", password_hash="unused",
            role=UserRole.CHILD, child_id=1, active=True,
        )
        session.add(child_user)
        session.flush()
        session.add(CalendarMember(
            id="22222222-2222-2222-2222-222222222222", household_id=1, kind="child",
            user_id=None, child_id=1, display_name="Child", accent="#654321",
        ))
    session.flush()
    return household, parent, parent_member, child_user


def _event(session: Session, member: CalendarMember, *, start: datetime, version: int = 1) -> CalendarEvent:
    event = CalendarEvent(
        id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", household_id=1,
        created_by_member_id=member.id, organizer_member_id=member.id,
        scope="family", title="Private family title", status="confirmed", busy_mode="busy",
        all_day=False, start_local=start.strftime("%Y-%m-%dT%H:%M"),
        end_local=(start + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M"), timezone="UTC",
        start_utc=start, end_utc=start + timedelta(hours=1), version=version,
        screen_mode="hidden",
    )
    session.add(event)
    session.flush()
    return event


def test_calendar_defaults_are_separate_and_chore_defaults_unchanged(session: Session) -> None:
    _, parent, _, _ = _seed(session)
    settings = get_user_notification_settings(session, parent.id)
    assert settings["chores"] == DEFAULT_CHORE_NOTIFICATION_SETTINGS
    assert notification_channel_enabled(settings["calendar"], "in_app") is True
    assert notification_channel_enabled(settings["calendar"], "browser_push") is False
    assert notification_channel_enabled(settings["calendar"], "native_push") is False
    quiet_until = quiet_hours_end(
        datetime(2026, 12, 18, 21, 30, tzinfo=UTC),
        "Europe/Berlin",
        settings["calendar"] | {"quiet_hours_timezone": "Europe/Berlin"},
    )
    assert quiet_until == datetime(2026, 12, 19, 6, 0, tzinfo=UTC)


def test_event_hook_materializes_and_due_pass_authorizes_inbox(session: Session) -> None:
    _, parent, member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(session, member, start=now + timedelta(minutes=15))
    assert active_calendar_user(session, parent, 1), ModuleService().user_grants(session, parent)
    assert can_view_event(session, event=event, actor=parent)
    result = record_event_change(
        session, household_id=1, actor=parent, event=event, change=CalendarChange(kind="created")
    )
    assert result.triggers_created == 1
    trigger = session.scalars(select(CalendarReminderTrigger)).one()
    assert trigger.state == "scheduled"
    assert run_calendar_due_pass_in_session(session, now=now, limit=1) == {"claimed": 1, "queued": 1}
    notification = session.scalars(select(Notification)).one()
    assert notification.title == "Upcoming calendar item"
    metadata, link_url = authorized_link_metadata(session, notification=notification, user=parent)
    assert metadata == {
        "notification_id": notification.id,
        "module_key": "calendar",
        "link": {"kind": "calendar_event", "event_id": event.id},
    }
    assert link_url == f"/chore/calendar?event={event.id}"
    inbox = list_my_notifications(unread=0, limit=50, session=session, user=parent)
    assert inbox.unread_count == 1
    trigger_expiry = (
        trigger.expires_at.astimezone(UTC)
        if trigger.expires_at.tzinfo
        else trigger.expires_at.replace(tzinfo=UTC)
    )
    expected_inbox_metadata = {
        **metadata,
        "reminder": {
            "id": trigger.id,
            "expires_at": trigger_expiry.isoformat().replace("+00:00", "Z"),
            "series": False,
        },
    }
    assert inbox.items[0].link_metadata == expected_inbox_metadata
    detail = get_my_notification(notification.id, session=session, user=parent)
    assert detail.link_metadata == expected_inbox_metadata
    assert detail.id == notification.id

    access = session.get(HouseholdModuleAccess, {"household_id": 1, "module_key": "calendar"})
    access.enabled = False
    session.flush()
    assert authorized_link_metadata(session, notification=notification, user=parent) is None
    assert list_my_notifications(unread=0, limit=50, session=session, user=parent).unread_count == 0
    access.enabled = True
    session.flush()

    invalidated = invalidate_calendar_alerts(
        session, household_id=1, event_id=event.id, reason="access_changed"
    )
    assert invalidated >= 1
    assert authorized_link_metadata(session, notification=notification, user=parent) is None


def test_due_pass_is_bounded_and_expires_stale_rows(session: Session) -> None:
    _, parent, member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(session, member, start=now + timedelta(minutes=15))
    record_event_change(session, household_id=1, actor=parent, event=event, change=CalendarChange(kind="created"))
    base = session.scalars(select(CalendarReminderTrigger)).one()
    for index in range(2):
        session.add(CalendarReminderTrigger(
            household_id=1, user_id=parent.id, event_id=event.id, kind="upcoming",
            channels_json='["in_app"]', logical_key=f"extra-{index}", due_at=base.due_at,
            expires_at=base.expires_at, event_version=event.version, rule_revision=base.rule_revision,
        ))
    session.flush()
    result = run_calendar_due_pass_in_session(session, now=now, limit=2)
    assert result["claimed"] == 2
    assert len(session.scalars(select(CalendarReminderTrigger).where(CalendarReminderTrigger.state == "scheduled")).all()) == 1


def test_refresh_materializes_recurring_occurrences_by_delivery_time(session: Session) -> None:
    _, parent, member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(session, member, start=now + timedelta(minutes=15))
    event.recurrence_json = json.dumps({
        "frequency": "daily", "interval": 1, "weekdays": [], "month_days": [], "months": [],
        "end": {"kind": "after_count", "count": 2}, "nonexistent_time": "skip",
        "ambiguous_time": "earlier", "short_month": "skip", "leap_day": "leap_years_only",
        "excluded_dates": [], "additional_dates": [],
    })
    record_event_change(session, household_id=1, actor=parent, event=event, change=CalendarChange(kind="created"))
    assert refresh_due_window_no_commit(session, now=now, limit=10) == 1
    keys = [row.original_occurrence_key for row in session.scalars(
        select(CalendarReminderTrigger).order_by(CalendarReminderTrigger.due_at)
    ).all()]
    assert len(keys) == 2
    assert keys[1] is not None


def test_cosmetic_edit_does_not_replay_already_queued_offset(session: Session) -> None:
    _, parent, member, _ = _seed(session)
    now = datetime.now(UTC).replace(microsecond=0)
    event = _event(session, member, start=now + timedelta(minutes=15))
    record_event_change(session, household_id=1, actor=parent, event=event, change=CalendarChange(kind="created"))
    assert run_calendar_due_pass_in_session(session, now=now, limit=10)["queued"] == 1
    event.version += 1
    event.title = "Cosmetic rename"
    session.flush()
    result = record_event_change(
        session, household_id=1, actor=parent, event=event, change=CalendarChange(kind="updated")
    )
    assert result.triggers_created == 0
    assert len(session.scalars(select(CalendarReminderTrigger)).all()) == 1


def test_rules_digest_snooze_and_series_mute_are_personal(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    identity_created_at = datetime(2026, 12, 1, 12, tzinfo=UTC)
    outside_digest_window = datetime(2026, 12, 19, 5, 6, 51, tzinfo=UTC)
    inside_digest_window = datetime(2026, 12, 19, 7, 6, 51, tzinfo=UTC)

    class AnchoredDateTime(datetime):
        current = outside_digest_window

        @classmethod
        def now(cls, tz=None):
            return cls.current.astimezone(tz) if tz else cls.current.replace(tzinfo=None)

    from app.services.calendar import alert_materialization, alert_preferences, reminder_actions

    monkeypatch.setattr(alert_materialization, "datetime", AnchoredDateTime)
    monkeypatch.setattr(alert_preferences, "datetime", AnchoredDateTime)
    monkeypatch.setattr(reminder_actions, "datetime", AnchoredDateTime)

    _, parent, member, child_user = _seed(session, with_child=True)
    child = session.get(Child, child_user.child_id)
    parent.created_at = identity_created_at
    child.created_at = identity_created_at
    child_user.created_at = identity_created_at
    session.flush()
    event = _event(session, member, start=outside_digest_window + timedelta(hours=6))
    event.created_at = outside_digest_window
    preference = get_or_create_preferences(session, user=parent)
    preference = apply_preference_changes(
        session,
        user=parent,
        expected_version=preference.version,
        changes=CalendarReminderPreferenceChanges.model_validate({
            "default_timed_rules": [{
                "kind": "offset", "amount": 30, "unit": "minutes",
                "channels": ["in_app", "browser_push"],
            }],
            "morning_digest": True,
            "browser_push_state": "enabled",
            "native_push_state": "disabled",
        }),
    )
    packed = pack_preferences(preference)
    assert packed["morning_digest"] is True
    assert packed["channel_states"][1:] == [
        {"channel": "browser_push", "state": "enabled"},
        {"channel": "native_push", "state": "disabled"},
    ]
    trigger = CalendarReminderTrigger(
        household_id=1, user_id=parent.id, event_id=event.id, kind="morning_digest",
        channels_json='["in_app"]', logical_key="digest-one",
        due_at=outside_digest_window.replace(tzinfo=None),
        expires_at=(outside_digest_window + timedelta(hours=5)).replace(tzinfo=None),
        event_version=event.version,
        rule_revision=preference.version,
    )
    session.add(trigger)
    session.flush()

    snooze_due = outside_digest_window + timedelta(minutes=10)
    with pytest.raises(ReminderNotFound, match="Reminder not found"):
        snooze_reminder_no_commit(
            session, user=child_user, reminder_id=trigger.id,
            until=snooze_due, now=outside_digest_window,
        )
    snoozed = snooze_reminder_no_commit(
        session, user=parent, reminder_id=trigger.id,
        until=snooze_due, now=outside_digest_window,
    )
    assert snoozed.state == "scheduled"
    outside_result = run_calendar_due_pass_in_session(
        session, now=outside_digest_window, limit=10
    )
    assert outside_result.get("claimed", 0) == 0
    assert session.get(CalendarReminderTrigger, trigger.id).state == "scheduled"
    assert session.get(CalendarReminderTrigger, trigger.id).notification_id is None
    canonical_key = "calendar:morning_digest:1:2026-12-19"
    assert session.scalar(select(CalendarReminderTrigger.id).where(
        CalendarReminderTrigger.logical_key == canonical_key
    )) is None

    snooze_result = run_calendar_due_pass_in_session(session, now=snooze_due, limit=10)
    assert snooze_result == {"claimed": 1, "queued": 1}
    assert session.get(CalendarReminderTrigger, trigger.id).state == "queued"
    manual_notification_id = session.get(CalendarReminderTrigger, trigger.id).notification_id
    assert run_calendar_due_pass_in_session(session, now=snooze_due, limit=10) == {}
    assert session.get(CalendarReminderTrigger, trigger.id).notification_id == manual_notification_id

    digest_result = run_calendar_due_pass_in_session(
        session, now=inside_digest_window, limit=10
    )
    assert digest_result == {"materialized": 1, "claimed": 1, "queued": 1}
    canonical = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.logical_key == canonical_key
    )).one()
    assert (canonical.kind, canonical.event_id, canonical.user_id, canonical.state) == (
        "morning_digest", None, parent.id, "queued"
    )
    digest_notification = session.get(Notification, canonical.notification_id)
    assert (digest_notification.user_id, digest_notification.category, digest_notification.title) == (
        parent.id, "morning_digest", "Calendar digest"
    )
    digest_link = session.get(CalendarNotificationLink, digest_notification.id)
    assert (digest_link.user_id, digest_link.target_kind) == (parent.id, "calendar_home")
    assert run_calendar_due_pass_in_session(
        session, now=inside_digest_window, limit=10
    ) == {}
    assert session.scalar(select(CalendarReminderTrigger.id).where(
        CalendarReminderTrigger.logical_key == canonical_key
    )) == canonical.id
    assert session.scalars(select(Notification).order_by(Notification.id)).all() == [
        session.get(Notification, manual_notification_id), digest_notification
    ]

    AnchoredDateTime.current = inside_digest_window + timedelta(minutes=1)
    dismissed = dismiss_reminder_no_commit(
        session, user=parent, reminder_id=trigger.id, mute_series=True
    )
    assert dismissed.state == "dismissed"
    mutes = session.scalars(select(CalendarReminderMute)).all()
    assert [(mute.user_id, mute.event_id) for mute in mutes] == [(parent.id, event.id)]
    assert canonical.state == "queued"
    assert pack_preferences(get_or_create_preferences(session, user=parent)) == packed


def test_request_outcome_notifies_requester_but_not_unrelated_child(session: Session) -> None:
    _, parent, _, child_user = _seed(session, with_child=True)
    other_child = Child(id=2, household_id=1, name="Sibling", active=True)
    session.add(other_child)
    session.flush()
    sibling = User(
        id=3, household_id=1, email="sibling@example.test", password_hash="unused",
        role=UserRole.CHILD, child_id=2, active=True,
    )
    session.add(sibling)
    session.flush()
    session.add(CalendarMember(
        id="33333333-3333-3333-3333-333333333333", household_id=1, kind="child",
        user_id=None, child_id=2, display_name="Sibling", accent="#abcdef",
    ))
    now = datetime.now(UTC).replace(microsecond=0)
    request = CalendarRequest(
        id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", household_id=1,
        requester_user_id=child_user.id, requester_member_id="22222222-2222-2222-2222-222222222222",
        requester_display_name="Child", requester_accent="#654321", kind="new_event", state="declined",
        proposal={"title": "Private proposal"}, proposal_start_at=now + timedelta(days=1),
        version=2, expires_at=now + timedelta(days=1), decided_at=now, decided_by_user_id=parent.id,
    )
    session.add(request)
    session.flush()
    result = record_request_outcome(
        session, household_id=1, actor=parent, request=request, outcome="declined"
    )
    assert result.notifications_created == 1
    notifications = session.scalars(select(Notification)).all()
    assert [row.user_id for row in notifications] == [child_user.id]
    link = session.get(CalendarNotificationLink, notifications[0].id)
    assert link.request_id == request.id
    assert all(row.user_id != sibling.id for row in notifications)


def test_push_payload_is_generic_and_contains_no_calendar_content() -> None:
    notification = Notification(
        id=42, household_id=1, user_id=1, module_key="calendar", category="upcoming",
        title="Secret title", body="Secret place and time", link_url="/chore/calendar?event=secret",
        in_app_visible=True,
    )
    payload = generic_push_payload(notification)
    encoded = json.dumps(payload)
    assert payload == {
        "title": "Family Manager",
        "body": "You have a new notification.",
        "data": {"notification_id": 42, "module_key": "calendar"},
    }
    assert "Secret" not in encoded and "event=" not in encoded


def test_alert_router_paths_are_relative_to_calendar_root() -> None:
    from collections import Counter

    from fastapi import routing as fastapi_routing

    from app.api.calendar_alerts import router

    mounted = Counter(
        (route.path, frozenset(route.methods or ()))
        for route in fastapi_routing.iter_route_contexts(router.routes)
    )
    assert mounted == Counter(
        {
            ("/reminder-preferences", frozenset({"GET"})): 1,
            ("/reminder-preferences", frozenset({"PATCH"})): 1,
            ("/reminders/{reminder_id}/snooze", frozenset({"POST"})): 1,
            ("/reminders/{reminder_id}/dismiss", frozenset({"POST"})): 1,
            (
                "/members/{opaque_member_id}/reminder-defaults",
                frozenset({"GET"}),
            ): 1,
            (
                "/members/{opaque_member_id}/reminder-defaults",
                frozenset({"PATCH"}),
            ): 1,
        }
    )


def test_alert_migration_upgrade_and_downgrade_on_disposable_sqlite(tmp_path: Path) -> None:
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from app.models.calendar_alerts import CALENDAR_ALERT_MODELS

    database = create_engine(f"sqlite:///{tmp_path / 'alerts-migration.db'}", future=True)
    Base.metadata.create_all(database)
    with database.begin() as connection:
        for model in reversed(CALENDAR_ALERT_MODELS):
            model.__table__.drop(connection, checkfirst=True)
        spec = importlib.util.spec_from_file_location(
            "calendar_alerts_revision",
            Path(__file__).parents[1] / "alembic/versions/20261218_0037_calendar_alerts.py",
        )
        assert spec is not None and spec.loader is not None
        revision = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(revision)
        revision.op = Operations(MigrationContext.configure(connection))
        assert revision.revision == "20261218_0037"
        assert revision.down_revision == "20261218_0036"
        revision.upgrade()
        expected = {model.__tablename__ for model in CALENDAR_ALERT_MODELS}
        assert expected <= set(inspect(connection).get_table_names())
        due_indexes = {item["name"] for item in inspect(connection).get_indexes("calendar_reminder_triggers")}
        assert "ix_calendar_reminder_due" in due_indexes
        revision.downgrade()
        assert expected.isdisjoint(inspect(connection).get_table_names())
    database.dispose()
