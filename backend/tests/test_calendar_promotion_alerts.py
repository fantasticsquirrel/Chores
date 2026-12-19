from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.calendar_requests import CalendarRequest
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.services.calendar.alert_authorization import authorized_link_metadata
from app.services.calendar.alert_materialization import refresh_due_window_no_commit
from app.services.calendar.alerts import (
    CalendarChange,
    materialize_event_triggers,
    record_event_change,
    record_request_outcome,
)
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.modules import ModuleService

_ = ALL_MODELS

ROOT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
DETACHED_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
CHILD_MEMBER_ID = "22222222-2222-2222-2222-222222222222"
AFFECTED_KEY = "2027-01-12T16:00"
UNCHANGED_KEY = "2027-01-19T16:00"
FUTURE_KEY = "2027-01-26T16:00"


@pytest.fixture
def session(tmp_path: Path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'calendar-promotion-alerts.db'}", future=True
    )
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False, expire_on_commit=False) as value:
        yield value
    engine.dispose()


def _seed(session: Session) -> tuple[User, User, CalendarMember, CalendarMember]:
    household = Household(
        id=1, name="Home", timezone="UTC", owner_user_id=1
    )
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
    session.add(
        HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True)
    )
    parent_member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111",
        household_id=1,
        kind="parent",
        user_id=parent.id,
        child_id=None,
        display_name="Parent",
        accent="#123456",
    )
    child_member = CalendarMember(
        id=CHILD_MEMBER_ID,
        household_id=1,
        kind="child",
        user_id=None,
        child_id=child_record.id,
        display_name="Child",
        accent="#654321",
    )
    session.add_all((parent_member, child_member))
    session.flush()
    return parent, child, parent_member, child_member


def _event(
    session: Session,
    member: CalendarMember,
    *,
    event_id: str,
    start: datetime,
    scope: str,
    recurrence: bool,
) -> CalendarEvent:
    event = CalendarEvent(
        id=event_id,
        household_id=1,
        created_by_member_id=member.id,
        organizer_member_id=member.id,
        scope=scope,
        title="Private weekly swim" if recurrence else "Family swim",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local=start.strftime("%Y-%m-%dT%H:%M"),
        end_local=(start + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M"),
        timezone="UTC",
        start_utc=start,
        end_utc=start + timedelta(hours=1),
        recurrence_json=(
            json.dumps(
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
            )
            if recurrence
            else None
        ),
        reminder_rules_json=json.dumps(
            [
                {
                    "kind": "offset",
                    "amount": 15,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ]
        ),
        version=1,
        screen_mode="hidden",
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
        updated_at=datetime(2026, 12, 1, tzinfo=UTC),
    )
    session.add(event)
    session.flush()
    return event


def _trigger_by_key(session: Session, key: str) -> CalendarReminderTrigger:
    return session.scalars(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.event_id == ROOT_ID,
            CalendarReminderTrigger.original_occurrence_key == key,
        )
    ).one()


def _add_attempts(
    session: Session, notification_id: int, prefix: str
) -> tuple[NotificationDeliveryAttempt, NotificationDeliveryAttempt]:
    accepted = NotificationDeliveryAttempt(
        notification_id=notification_id,
        channel=f"native:{prefix}:accepted",
        status="accepted",
        attempted_at=datetime(2027, 1, 1, tzinfo=UTC),
    )
    delivered = NotificationDeliveryAttempt(
        notification_id=notification_id,
        channel=f"native:{prefix}:delivered",
        status="provider_delivered",
        attempted_at=datetime(2027, 1, 1, tzinfo=UTC),
    )
    session.add_all((accepted, delivered))
    session.flush()
    return accepted, delivered


def test_occurrence_promotion_preserves_other_series_alerts_and_delivery(
    session: Session,
) -> None:
    parent, child, _, child_member = _seed(session)
    root = _event(
        session,
        child_member,
        event_id=ROOT_ID,
        start=datetime(2027, 1, 5, 16, tzinfo=UTC),
        scope="personal",
        recurrence=True,
    )
    preference = get_or_create_preferences(session, user=child)
    starts = [datetime(2027, 1, day, 16, tzinfo=UTC) for day in (5, 12, 19, 26)]
    for start in starts:
        key = start.strftime("%Y-%m-%dT%H:%M")
        assert materialize_event_triggers(
            session,
            root,
            [child],
            key,
            occurrence_start=start,
            occurrence_end=start + timedelta(hours=1),
            now=datetime(2027, 1, 1, tzinfo=UTC),
        ) == 1

    first_due = run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 12, 15, 45, tzinfo=UTC), limit=10
    )
    assert first_due == {"claimed": 2, "expired": 1, "queued": 1}
    second_due = run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 19, 15, 45, tzinfo=UTC), limit=10
    )
    assert second_due == {"claimed": 1, "queued": 1}
    affected = _trigger_by_key(session, AFFECTED_KEY)
    unchanged = _trigger_by_key(session, UNCHANGED_KEY)
    future = _trigger_by_key(session, FUTURE_KEY)
    affected_notification = session.get(Notification, affected.notification_id)
    unchanged_notification = session.get(Notification, unchanged.notification_id)
    affected_accepted, affected_delivered = _add_attempts(
        session, affected_notification.id, "affected"
    )
    unchanged_accepted, unchanged_delivered = _add_attempts(
        session, unchanged_notification.id, "unchanged"
    )

    root.version = 2
    session.add(
        CalendarRecurrenceException(
            event_id=root.id,
            household_id=root.household_id,
            original_occurrence_key=AFFECTED_KEY,
            action="cancel",
        )
    )
    session.flush()
    before_notifications = len(session.scalars(select(Notification)).all())
    result = record_event_change(
        session,
        household_id=1,
        actor=parent,
        event=root,
        change=CalendarChange(
            kind="occurrence_promoted", original_occurrence_key=AFFECTED_KEY
        ),
    )

    assert result.notifications_created == 0
    assert result.triggers_created == 0
    assert result.rows_invalidated == 2
    assert len(session.scalars(select(Notification)).all()) == before_notifications
    assert affected.state == "invalidated"
    assert affected.invalidation_reason == "event_occurrence_promoted"
    assert session.get(CalendarNotificationLink, affected_notification.id).invalidated_at
    assert affected_accepted.status == "disabled"
    assert affected_delivered.status == "provider_delivered"
    assert unchanged.state == "queued"
    assert future.state == "scheduled"
    assert unchanged.event_version == root.version == future.event_version
    assert unchanged_accepted.status == "accepted"
    assert unchanged_delivered.status == "provider_delivered"

    metadata, _ = authorized_link_metadata(
        session, notification=unchanged_notification, user=child
    )
    assert metadata["link"] == {
        "kind": "calendar_event",
        "event_id": root.id,
        "original_occurrence_key": UNCHANGED_KEY,
    }
    assert authorized_link_metadata(
        session, notification=affected_notification, user=child
    ) is None
    assert refresh_due_window_no_commit(
        session, now=datetime(2027, 1, 20, tzinfo=UTC), limit=20
    ) == 0
    assert len(session.scalars(select(CalendarReminderTrigger)).all()) == 4

    delivered = run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 26, 15, 45, tzinfo=UTC), limit=10
    )
    assert delivered == {"claimed": 1, "queued": 1}
    assert run_calendar_due_pass_in_session(
        session, now=datetime(2027, 1, 26, 15, 45, tzinfo=UTC), limit=10
    ) == {}
    future_notification = session.get(Notification, future.notification_id)
    assert authorized_link_metadata(
        session, notification=future_notification, user=child
    ) is not None

    replay = record_event_change(
        session,
        household_id=1,
        actor=parent,
        event=root,
        change={
            "kind": "occurrence_promoted",
            "original_occurrence_key": AFFECTED_KEY,
        },
    )
    assert replay == type(replay)()
    assert len(session.scalars(select(Notification)).all()) == before_notifications + 1
    assert preference.version == 1


def test_occurrence_promotion_requires_cancel_marker_and_caller_can_roll_back(
    session: Session,
) -> None:
    parent, child, _, child_member = _seed(session)
    root = _event(
        session,
        child_member,
        event_id=ROOT_ID,
        start=datetime(2027, 1, 5, 16, tzinfo=UTC),
        scope="personal",
        recurrence=True,
    )
    assert materialize_event_triggers(
        session,
        root,
        [child],
        AFFECTED_KEY,
        occurrence_start=datetime(2027, 1, 12, 16, tzinfo=UTC),
        now=datetime(2027, 1, 1, tzinfo=UTC),
    ) == 1
    session.commit()

    root.version = 2
    with pytest.raises(ValueError, match="promotion"):
        record_event_change(
            session,
            household_id=1,
            actor=parent,
            event=root,
            change={
                "kind": "occurrence_promoted",
                "original_occurrence_key": AFFECTED_KEY,
            },
        )
    session.rollback()

    assert session.get(CalendarEvent, ROOT_ID).version == 1
    trigger = _trigger_by_key(session, AFFECTED_KEY)
    assert trigger.state == "scheduled"
    assert trigger.invalidated_at is None


def test_detached_event_and_approval_notifications_resolve_public_item(
    session: Session,
) -> None:
    parent, child, _, child_member = _seed(session)
    source = _event(
        session,
        child_member,
        event_id=ROOT_ID,
        start=datetime(2027, 1, 5, 16, tzinfo=UTC),
        scope="personal",
        recurrence=True,
    )
    detached = _event(
        session,
        child_member,
        event_id=DETACHED_ID,
        start=datetime(2027, 1, 12, 18, tzinfo=UTC),
        scope="selected",
        recurrence=False,
    )
    session.add(
        CalendarEventParticipant(
            event_id=detached.id,
            member_id=child_member.id,
            household_id=1,
            role="required",
            response="going",
        )
    )
    session.flush()
    created = record_event_change(
        session,
        household_id=1,
        actor=parent,
        event=detached,
        change=CalendarChange(kind="created"),
    )
    assert created.notifications_created == 1
    assert created.triggers_created == 1

    request = CalendarRequest(
        id="cccccccc-cccc-cccc-cccc-cccccccccccc",
        household_id=1,
        requester_user_id=child.id,
        requester_member_id=child_member.id,
        requester_display_name="Child",
        requester_accent="#654321",
        kind="promote_event",
        state="approved",
        source_event_id=source.id,
        source_event_version=1,
        original_occurrence_key=AFFECTED_KEY,
        recurrence_scope="occurrence",
        proposal={"title": "Family swim"},
        proposal_start_at=detached.start_utc,
        version=2,
        expires_at=detached.start_utc,
        decided_at=datetime(2027, 1, 1, tzinfo=UTC),
        decided_by_user_id=parent.id,
        published_event_id=detached.id,
    )
    session.add(request)
    session.flush()
    outcome = record_request_outcome(
        session,
        household_id=1,
        actor=parent,
        request=request,
        outcome="approved",
        published_event=detached,
    )
    assert outcome.notifications_created == 1

    notification = session.scalars(
        select(Notification).where(Notification.category == "calendar_request")
    ).one()
    link = session.get(CalendarNotificationLink, notification.id)
    assert link.event_id == detached.id
    assert link.request_id is None
    assert link.original_occurrence_key is None
    metadata, url = authorized_link_metadata(
        session, notification=notification, user=child
    )
    assert metadata["link"] == {
        "kind": "calendar_event",
        "event_id": detached.id,
    }
    assert url == f"/chore/calendar?event={detached.id}"
    assert source.id not in url
    assert AFFECTED_KEY not in url
