from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from app.models.calendar import CalendarEventParticipant
from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderMute,
)
from app.services.calendar.alert_authorization import (
    authorized_link_metadata,
    calendar_notification_delivery_authorized,
    notification_authorized,
)
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.notification_preferences import update_user_notification_settings

from test_calendar_conflict_notices import calendar_session
from test_calendar_rolling_conflicts import (
    ROLLING_PASS,
    _conflicts,
    _seed_future_collision,
)


@pytest.fixture
def consented_calendar_session(calendar_session):
    session, _, affected_user, _, _ = calendar_session
    update_user_notification_settings(
        session,
        affected_user.id,
        "calendar",
        {"browser_push_enabled": True, "native_push_enabled": True},
    )
    preference = get_or_create_preferences(session, user=affected_user)
    preference.browser_push_state = "enabled"
    preference.native_push_state = "enabled"
    session.commit()
    return calendar_session


def _assert_authorized(session, notice, user, expected: bool) -> None:
    metadata = authorized_link_metadata(
        session, notification=notice, user=user
    )
    assert (metadata is not None) is expected
    assert notification_authorized(session, notice, user) is expected
    for channel in ("in_app", "browser_push", "native_push"):
        assert calendar_notification_delivery_authorized(
            session,
            notification=notice,
            user=user,
            channel=channel,
        ) is expected


@pytest.mark.parametrize(
    "revocation",
    ("cancelled", "counterpart_mute", "declined", "non_overlap"),
)
def test_queued_daily_conflict_fails_closed_when_counterpart_stops_authorizing(
    consented_calendar_session, revocation: str
) -> None:
    session, parent, affected_user, _, members = consented_calendar_session
    events = _seed_future_collision(session, parent, members)

    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    notices = _conflicts(session)
    assert len(notices) == 1
    notice = notices[0]
    link = session.get(CalendarNotificationLink, notice.id)
    assert link is not None
    linked = next(event for event in events if event.id == link.event_id)
    counterpart = next(event for event in events if event.id != link.event_id)
    assert linked.id != counterpart.id
    _assert_authorized(session, notice, affected_user, True)

    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    assert [row.id for row in _conflicts(session)] == [notice.id]

    if revocation == "cancelled":
        counterpart.status = "cancelled"
    elif revocation == "counterpart_mute":
        session.add(
            CalendarReminderMute(
                household_id=counterpart.household_id,
                user_id=affected_user.id,
                event_id=counterpart.id,
            )
        )
    elif revocation == "declined":
        participant = session.scalar(
            select(CalendarEventParticipant).where(
                CalendarEventParticipant.event_id == counterpart.id,
                CalendarEventParticipant.member_id == members["affected"].id,
            )
        )
        assert participant is not None
        participant.response = "declined"
    else:
        offset = timedelta(hours=4)
        counterpart.start_utc += offset
        counterpart.end_utc += offset
        counterpart.start_local = (
            datetime.fromisoformat(counterpart.start_local) + offset
        ).isoformat(timespec="minutes")
        counterpart.end_local = (
            datetime.fromisoformat(counterpart.end_local) + offset
        ).isoformat(timespec="minutes")
    session.flush()

    assert _conflicts(session)[0].id == notice.id
    _assert_authorized(session, notice, affected_user, False)
