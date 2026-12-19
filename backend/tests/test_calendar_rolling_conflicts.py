from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarRecurrenceException,
)
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderMute
from app.models.modules import UserModuleAccess
from app.models.notifications import Notification
from app.schemas.calendar import EventWrite
from app.services.calendar.alert_authorization import (
    authorized_link_metadata,
    calendar_notification_delivery_authorized,
)
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.writing import create_event_no_commit

from test_calendar_conflict_notices import (
    _conflict_token,
    _event_payload,
    calendar_session,
)


FIRST_PASS = datetime(2027, 1, 4, tzinfo=UTC)
ROLLING_PASS = datetime(2027, 1, 6, tzinfo=UTC)
COLLISION_END = datetime(2027, 4, 5, 11, tzinfo=UTC)
COLLISION_KEY = "2027-04-05T10:00"


def _recurrence(
    *,
    frequency: str = "weekly",
    interval: int = 1,
    weekdays: list[str] | None = None,
    count: int = 20,
) -> dict:
    return {
        "frequency": frequency,
        "interval": interval,
        "weekdays": weekdays or [],
        "month_days": [],
        "ordinal_weekday": None,
        "months": [],
        "end": {"kind": "after_count", "date": None, "count": count},
        "nonexistent_time": "skip",
        "ambiguous_time": "earlier",
        "short_month": "skip",
        "leap_day": "leap_years_only",
        "excluded_dates": [],
        "additional_dates": [],
    }


def _write(
    members,
    *,
    title: str,
    start: str,
    end: str,
    participant: str = "affected",
    recurrence: dict | None = None,
    sibling_can_view: bool = False,
) -> EventWrite:
    participant_id = members[participant].id
    viewer_ids = [participant_id]
    if sibling_can_view:
        viewer_ids.append(members["sibling"].id)
    return EventWrite.model_validate(
        {
            "title": title,
            "scope": "selected",
            "time": {
                "all_day": False,
                "start": start,
                "end": end,
                "timezone": "UTC",
            },
            "organizer_member_id": members["parent"].id,
            "viewer_member_ids": viewer_ids,
            "participants": [{"member_id": participant_id, "role": "required"}],
            "guests": [],
            "description": "Private description",
            "private_notes": "Private notes",
            "place": "Private place",
            "directions_url": "https://private.example.test/directions",
            "meeting_url": "https://private.example.test/meeting",
            "tags": [],
            "busy_mode": "busy",
            "recurrence": recurrence,
            "transport_legs": [],
            "resource_reservations": [],
            "reminder_rules": [],
            "screen_publication": {"mode": "hidden"},
            "source_links": [],
        }
    )


def _create(
    session: Session,
    parent,
    data: EventWrite,
    *,
    conflict_token: str | None = None,
) -> CalendarEvent:
    return create_event_no_commit(
        session,
        actor=parent,
        data=data,
        conflict_acknowledgement_token=conflict_token,
        record_alerts=False,
    )


def _conflicts(session: Session) -> list[Notification]:
    return list(
        session.scalars(
            select(Notification)
            .where(Notification.category == "calendar_conflict")
            .order_by(Notification.id)
        )
    )


def _seed_future_collision(
    session: Session,
    parent,
    members,
    *,
    participant: str = "affected",
    sibling_can_view: bool = False,
) -> tuple[CalendarEvent, CalendarEvent]:
    one_off = _create(
        session,
        parent,
        _write(
            members,
            title="Private future appointment",
            start="2027-04-05T10:30",
            end="2027-04-05T11:00",
            participant=participant,
            sibling_can_view=sibling_can_view,
        ),
    )
    weekly = _create(
        session,
        parent,
        _write(
            members,
            title="Private weekly routine",
            start="2027-01-04T10:00",
            end="2027-01-04T11:00",
            participant=participant,
            recurrence=_recurrence(weekdays=["MO"]),
            sibling_can_view=sibling_can_view,
        ),
    )
    session.commit()
    return one_off, weekly


def test_daily_scan_finds_day_91_collision_once_with_safe_authorized_target(
    calendar_session,
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    one_off, weekly = _seed_future_collision(
        session, parent, members, sibling_can_view=True
    )

    run_calendar_due_pass_in_session(session, now=FIRST_PASS, limit=100)
    assert _conflicts(session) == []

    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    notices = _conflicts(session)
    assert len(notices) == 1
    notice = notices[0]
    assert notice.user_id == affected_user.id
    assert notice.title == "Calendar conflict"
    assert notice.body == "A calendar item overlaps another item on your schedule."
    private_values = {
        one_off.id,
        weekly.id,
        one_off.title,
        weekly.title,
        "Private description",
        "Private notes",
        "Private place",
        "private.example.test",
    }
    assert all(value not in notice.title + notice.body for value in private_values)
    assert notice.link_url == ""
    assert {row.user_id for row in notices} == {affected_user.id}
    assert parent.id not in {row.user_id for row in notices}
    assert sibling_user.id not in {row.user_id for row in notices}

    link = session.get(CalendarNotificationLink, notice.id)
    assert link is not None
    assert link.event_id in {one_off.id, weekly.id}
    if link.event_id == weekly.id:
        assert link.original_occurrence_key == COLLISION_KEY
    assert notice.expires_at is not None
    expiry = notice.expires_at.replace(tzinfo=notice.expires_at.tzinfo or UTC)
    assert expiry > COLLISION_END
    assert authorized_link_metadata(
        session, notification=notice, user=affected_user
    ) is not None
    assert calendar_notification_delivery_authorized(
        session,
        notification=notice,
        user=affected_user,
        channel="in_app",
    )

    session.commit()
    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    session.commit()
    run_calendar_due_pass_in_session(
        session, now=ROLLING_PASS + timedelta(days=1), limit=100
    )
    assert len(_conflicts(session)) == 1


def test_daily_scan_handles_two_series_and_participating_parent(calendar_session) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    sparse = _create(
        session,
        parent,
        _write(
            members,
            title="Sparse private series",
            start="2027-01-05T10:30",
            end="2027-01-05T11:00",
            participant="parent",
            recurrence=_recurrence(frequency="daily", interval=90, count=2),
        ),
    )
    weekly = _create(
        session,
        parent,
        _write(
            members,
            title="Parent weekly series",
            start="2027-01-04T10:00",
            end="2027-01-04T11:00",
            participant="parent",
            recurrence=_recurrence(weekdays=["MO"]),
        ),
    )
    session.commit()

    run_calendar_due_pass_in_session(session, now=FIRST_PASS, limit=100)
    assert _conflicts(session) == []
    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)

    notices = _conflicts(session)
    assert len(notices) == 1
    assert notices[0].user_id == parent.id
    assert notices[0].user_id not in {affected_user.id, sibling_user.id}
    link = session.get(CalendarNotificationLink, notices[0].id)
    assert link is not None
    assert link.event_id in {sparse.id, weekly.id}


@pytest.mark.parametrize(
    "suppression", ["mute", "declined", "access_off", "preference_disabled"]
)
def test_daily_scan_respects_recipient_suppression(
    calendar_session, suppression: str
) -> None:
    session, parent, affected_user, _, members = calendar_session
    one_off, weekly = _seed_future_collision(session, parent, members)
    if suppression == "mute":
        session.add_all([
            CalendarReminderMute(
                household_id=1, user_id=affected_user.id, event_id=event.id
            )
            for event in (one_off, weekly)
        ])
    elif suppression == "declined":
        for event in (one_off, weekly):
            participant = session.scalar(
                select(CalendarEventParticipant).where(
                    CalendarEventParticipant.event_id == event.id,
                    CalendarEventParticipant.member_id == members["affected"].id,
                )
            )
            assert participant is not None
            participant.response = "declined"
    elif suppression == "access_off":
        session.add(
            UserModuleAccess(
                user_id=affected_user.id,
                module_key="calendar",
                can_view=False,
                can_manage=False,
            )
        )
    else:
        get_or_create_preferences(session, user=affected_user).conflict_alerts = False
    session.commit()

    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    assert _conflicts(session) == []


@pytest.mark.parametrize("non_conflict", ["cancelled_occurrence", "touching_end"])
def test_daily_scan_ignores_cancelled_or_half_open_non_conflicts(
    calendar_session, non_conflict: str
) -> None:
    session, parent, _, _, members = calendar_session
    one_off = _create(
        session,
        parent,
        _write(
            members,
            title="Boundary item",
            start=(
                "2027-04-05T10:30"
                if non_conflict == "cancelled_occurrence"
                else "2027-04-05T11:00"
            ),
            end="2027-04-05T12:00",
        ),
    )
    weekly = _create(
        session,
        parent,
        _write(
            members,
            title="Weekly item",
            start="2027-01-04T10:00",
            end="2027-01-04T11:00",
            recurrence=_recurrence(weekdays=["MO"]),
        ),
    )
    if non_conflict == "cancelled_occurrence":
        session.add(
            CalendarRecurrenceException(
                event_id=weekly.id,
                household_id=weekly.household_id,
                original_occurrence_key=COLLISION_KEY,
                action="cancel",
                override_event_id=None,
            )
        )
    session.commit()

    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    assert _conflicts(session) == []
    assert one_off.id != weekly.id


def test_daily_scan_does_not_duplicate_acknowledged_conflict(calendar_session) -> None:
    session, parent, affected_user, _, members = calendar_session
    existing = _create(
        session,
        parent,
        _write(
            members,
            title="Existing private item",
            start="2027-01-04T10:00",
            end="2027-01-04T11:00",
        ),
    )
    candidate = _event_payload(
        members,
        title="Acknowledged weekly item",
        start="2027-01-04T10:30",
        end="2027-01-04T11:30",
    )
    candidate["recurrence"] = _recurrence(weekdays=["MO"])
    token = _conflict_token(session, parent, candidate)
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(candidate),
        conflict_acknowledgement_token=token,
    )
    session.commit()
    before = _conflicts(session)
    assert len(before) == 1
    assert before[0].user_id == affected_user.id

    run_calendar_due_pass_in_session(session, now=FIRST_PASS, limit=100)
    run_calendar_due_pass_in_session(
        session, now=FIRST_PASS + timedelta(days=1), limit=100
    )
    after = _conflicts(session)
    assert [row.id for row in after] == [before[0].id]
    assert existing.id is not None
