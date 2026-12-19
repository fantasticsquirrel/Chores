from __future__ import annotations

from datetime import UTC, date, datetime

from sqlalchemy import select

from app.models.calendar import CalendarMemberWindow
from app.models.calendar_alerts import CalendarNotificationLink
from app.models.calendar_conflict_scan import CalendarConflictWitness
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.services.calendar.alert_authorization import (
    authorized_link_metadata,
    notification_authorized,
)
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.conflict_notices import record_conflict_notices

from test_calendar_conflict_notices import calendar_session
from test_calendar_rolling_conflicts import (
    COLLISION_KEY,
    ROLLING_PASS,
    _conflicts,
    _seed_future_collision,
)


def _daily_conflict(calendar_session):
    session, parent, affected_user, _, members = calendar_session
    events = _seed_future_collision(session, parent, members)
    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    notice = _conflicts(session)[0]
    link = session.get(CalendarNotificationLink, notice.id)
    witness = session.scalar(
        select(CalendarConflictWitness).where(
            CalendarConflictWitness.notification_id == notice.id
        )
    )
    assert link is not None
    assert witness is not None
    return session, affected_user, events, notice, link, witness


def _pending_attempt(
    session, notification: Notification, *, channel: str = "browser_push"
) -> NotificationDeliveryAttempt:
    attempt = NotificationDeliveryAttempt(
        notification_id=notification.id,
        channel=channel,
        status="pending",
        attempted_at=datetime(2027, 1, 6, tzinfo=UTC),
        error_message="",
    )
    session.add(attempt)
    session.flush()
    return attempt


def test_conflict_without_exactly_one_notified_witness_fails_closed(
    calendar_session,
) -> None:
    session, user, events, notice, link, witness = _daily_conflict(
        calendar_session
    )
    attempt = _pending_attempt(session, notice)
    unrelated = Notification(
        household_id=user.household_id,
        user_id=user.id,
        module_key="calendar",
        category="calendar_change",
        title="Calendar updated",
        body="A calendar item you follow changed.",
        link_url="",
        dedup_key="unrelated-witness-guard",
    )
    session.add(unrelated)
    session.flush()
    unrelated_attempt = _pending_attempt(session, unrelated)

    session.delete(witness)
    session.flush()

    assert authorized_link_metadata(session, notification=notice, user=user) is None
    assert link.invalidated_at is not None
    assert attempt.status == "disabled"
    assert unrelated_attempt.status == "pending"

    link.invalidated_at = None
    link.invalidation_reason = ""
    replacement = CalendarConflictWitness(
        household_id=user.household_id,
        user_id=user.id,
        left_event_id=min(event.id for event in events),
        left_occurrence_key="2027-04-05T10:00",
        right_event_id=max(event.id for event in events),
        right_occurrence_key="2027-04-05T10:30",
        disposition="notified",
        notification_id=notice.id,
        expires_at=datetime(2027, 4, 6, 11, tzinfo=UTC),
    )
    session.add(replacement)
    session.flush()
    duplicate = CalendarConflictWitness(
        household_id=user.household_id,
        user_id=user.id,
        left_event_id=replacement.left_event_id,
        left_occurrence_key=replacement.left_occurrence_key,
        right_event_id=replacement.right_event_id,
        right_occurrence_key="2027-04-12T10:30",
        disposition="notified",
        notification_id=notice.id,
        expires_at=replacement.expires_at,
    )
    session.add(duplicate)
    session.flush()

    assert authorized_link_metadata(session, notification=notice, user=user) is None
    assert link.invalidated_at is not None
    assert unrelated_attempt.status == "pending"


def test_conflict_link_must_match_the_witnessed_recurring_occurrence(
    calendar_session,
) -> None:
    session, user, events, notice, link, _ = _daily_conflict(calendar_session)
    weekly = next(event for event in events if event.recurrence_json is not None)
    link.event_id = weekly.id
    link.original_occurrence_key = "2027-04-12T10:00"
    attempt = _pending_attempt(session, notice)
    session.flush()

    assert authorized_link_metadata(session, notification=notice, user=user) is None
    assert link.invalidated_at is not None
    assert attempt.status == "disabled"


def test_conflict_witness_must_match_the_notification_recipient(
    calendar_session,
) -> None:
    session, user, _, notice, link, witness = _daily_conflict(calendar_session)
    witness.user_id = 1
    attempt = _pending_attempt(session, notice)
    session.flush()

    assert authorized_link_metadata(session, notification=notice, user=user) is None
    assert link.invalidated_at is not None
    assert attempt.status == "disabled"


def test_conflict_notification_must_belong_to_the_calendar_module(
    calendar_session,
) -> None:
    session, user, _, notice, link, _ = _daily_conflict(calendar_session)
    notice.module_key = "chores"
    attempt = _pending_attempt(session, notice)
    session.flush()

    assert not notification_authorized(session, notice, user)
    assert link.invalidated_at is not None
    assert attempt.status == "disabled"


def test_revoked_linked_occurrence_suppresses_only_its_conflict_attempt(
    calendar_session,
) -> None:
    session, user, events, notice, link, _ = _daily_conflict(calendar_session)
    linked = next(event for event in events if event.id == link.event_id)
    attempt = _pending_attempt(session, notice)
    linked.status = "cancelled"
    session.flush()

    assert authorized_link_metadata(session, notification=notice, user=user) is None
    assert link.invalidated_at is not None
    assert attempt.status == "disabled"


def test_converted_change_notice_is_relinked_to_the_witnessed_occurrence(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    one_off, weekly = _seed_future_collision(session, parent, members)
    generic = Notification(
        household_id=weekly.household_id,
        user_id=affected_user.id,
        module_key="calendar",
        category="calendar_change",
        title="Calendar updated",
        body="A calendar item you follow changed.",
        link_url="",
        dedup_key=(
            f"calendar:event:{weekly.id}:v{weekly.version}:updated:"
            f"{affected_user.id}"
        ),
    )
    session.add(generic)
    session.flush()
    link = CalendarNotificationLink(
        notification_id=generic.id,
        household_id=weekly.household_id,
        user_id=affected_user.id,
        target_kind="calendar_event",
        event_id=weekly.id,
        original_occurrence_key=None,
    )
    session.add(link)
    session.flush()

    assert record_conflict_notices(
        session,
        actor=parent,
        root_event=weekly,
        effective_event=weekly,
        affected_member_ids=(members["affected"].id,),
        original_occurrence_key=COLLISION_KEY,
        generic_change_kind="updated",
    ) == 1

    witnesses = list(
        session.scalars(
            select(CalendarConflictWitness).where(
                CalendarConflictWitness.notification_id == generic.id
            )
        )
    )
    assert generic.category == "calendar_conflict"
    assert len(witnesses) == 1
    assert witnesses[0].disposition == "notified"
    assert link.event_id == weekly.id
    assert link.original_occurrence_key == COLLISION_KEY
    assert one_off.id in {
        witnesses[0].left_event_id,
        witnesses[0].right_event_id,
    }
    assert authorized_link_metadata(
        session, notification=generic, user=affected_user
    ) is not None


def test_recurring_conflict_uses_membership_at_actual_occurrence_time(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    one_off, weekly = _seed_future_collision(session, parent, members)
    one_off.scope = "family"
    weekly.scope = "family"
    session.add(
        CalendarMemberWindow(
            member_id=members["affected"].id,
            household_id=affected_user.household_id,
            active_from=date(2027, 4, 1),
            active_until=date(2027, 5, 1),
        )
    )
    session.commit()

    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)

    notices = _conflicts(session)
    assert len(notices) == 1
    assert notices[0].user_id == affected_user.id
    assert {one_off.id, weekly.id} == {
        session.scalar(
            select(CalendarConflictWitness.left_event_id).where(
                CalendarConflictWitness.notification_id == notices[0].id
            )
        ),
        session.scalar(
            select(CalendarConflictWitness.right_event_id).where(
                CalendarConflictWitness.notification_id == notices[0].id
            )
        ),
    }
