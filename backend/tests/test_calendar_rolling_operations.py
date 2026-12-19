"""Transactional and bounded black-box coverage for rolling conflict discovery."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
from threading import Barrier

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.identity import User
from app.models.notifications import Notification
from app.services.calendar.alert_authorization import authorized_link_metadata
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alerts import materialize_event_triggers
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session

from test_calendar_conflict_notices import calendar_session
from test_calendar_rolling_conflicts import (
    COLLISION_KEY,
    ROLLING_PASS,
    _create,
    _conflicts,
    _recurrence,
    _seed_future_collision,
    _write,
)


def _session(engine) -> Session:
    return Session(engine, autoflush=False, expire_on_commit=False)


def _assert_generic_authorized(
    session: Session, notice: Notification, user, event_ids: set[str]
) -> CalendarNotificationLink:
    assert notice.title == "Calendar conflict"
    assert notice.body == "A calendar item overlaps another item on your schedule."
    assert notice.link_url == ""
    link = session.get(CalendarNotificationLink, notice.id)
    assert link is not None
    assert link.event_id in event_ids
    assert authorized_link_metadata(
        session, notification=notice, user=user
    ) is not None
    return link


def _seed_collision_pairs(session, parent, members, count: int = 3):
    pairs = []
    starts = (10, 12, 14)[:count]
    one_offs = []
    for hour in starts:
        one_offs.append(
            _create(
                session,
                parent,
                _write(
                    members,
                    title=f"Private one-off {hour}",
                    start=f"2027-04-05T{hour:02d}:30",
                    end=f"2027-04-05T{hour:02d}:45",
                ),
            )
        )
    for hour, one_off in zip(starts, one_offs, strict=True):
        weekly = _create(
            session,
            parent,
            _write(
                members,
                title=f"Private weekly {hour}",
                start=f"2027-01-04T{hour:02d}:00",
                end=f"2027-01-04T{hour + 1:02d}:00",
                recurrence=_recurrence(weekdays=["MO"], count=30),
            ),
        )
        pairs.append((one_off.id, weekly.id))
    session.commit()
    return pairs


def test_rolled_back_due_pass_replays_once_with_resolvable_link(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    events = _seed_future_collision(session, parent, members)
    affected_user_id = affected_user.id
    event_ids = {event.id for event in events}
    engine = session.get_bind()

    run_calendar_due_pass_in_session(session, now=ROLLING_PASS, limit=100)
    transient = _conflicts(session)
    assert len(transient) == 1
    _assert_generic_authorized(
        session, transient[0], affected_user, event_ids
    )
    session.rollback()

    with _session(engine) as replay:
        assert _conflicts(replay) == []
        run_calendar_due_pass_in_session(replay, now=ROLLING_PASS, limit=100)
        replay.commit()
    with _session(engine) as duplicate_attempt:
        run_calendar_due_pass_in_session(
            duplicate_attempt, now=ROLLING_PASS + timedelta(minutes=1), limit=100
        )
        duplicate_attempt.commit()
    with _session(engine) as readback:
        readback_user = readback.get(User, affected_user_id)
        assert readback_user is not None
        notices = _conflicts(readback)
        assert len(notices) == 1
        _assert_generic_authorized(
            readback, notices[0], readback_user, event_ids
        )


def test_simultaneous_sqlite_due_passes_create_one_authorized_notice(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    events = _seed_future_collision(session, parent, members)
    affected_user_id = affected_user.id
    event_ids = tuple(event.id for event in events)
    engine = session.get_bind()
    session.close()
    gate = Barrier(3, timeout=5)

    def worker() -> dict[str, int]:
        with _session(engine) as concurrent_session:
            gate.wait()
            result = run_calendar_due_pass_in_session(
                concurrent_session, now=ROLLING_PASS, limit=100
            )
            concurrent_session.commit()
            return result

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(worker) for _ in range(2)]
        gate.wait()
        results = [future.result(timeout=15) for future in futures]
    assert len(results) == 2

    with _session(engine) as readback:
        readback_user = readback.get(User, affected_user_id)
        assert readback_user is not None
        notices = _conflicts(readback)
        assert len(notices) == 1
        assert notices[0].user_id == affected_user_id
        link = _assert_generic_authorized(
            readback, notices[0], readback_user, set(event_ids)
        )
        if link.event_id == event_ids[1]:
            assert link.original_occurrence_key == COLLISION_KEY
        conflict_links = readback.scalars(
            select(CalendarNotificationLink).where(
                CalendarNotificationLink.notification_id.in_(
                    [notice.id for notice in notices]
                )
            )
        ).all()
        assert len(conflict_links) == 1


def test_limit_one_eventually_discovers_each_disjoint_collision_once(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    pairs = _seed_collision_pairs(session, parent, members)
    affected_user_id = affected_user.id
    engine = session.get_bind()
    collision_deltas = []

    for minute in range(12):
        with _session(engine) as tick:
            before = len(_conflicts(tick))
            run_calendar_due_pass_in_session(
                tick, now=ROLLING_PASS + timedelta(minutes=minute), limit=1
            )
            after = len(_conflicts(tick))
            assert 0 <= after - before <= 1
            collision_deltas.append(after - before)
            tick.commit()

    with _session(engine) as readback:
        readback_user = readback.get(User, affected_user_id)
        assert readback_user is not None
        notices = _conflicts(readback)
        assert any(collision_deltas[1:])
        assert sum(collision_deltas) == len(pairs) == len(notices)
        targets = []
        for notice in notices:
            link = _assert_generic_authorized(
                readback,
                notice,
                readback_user,
                {event_id for pair in pairs for event_id in pair},
            )
            targets.append(link.event_id)
        assert all(sum(target in pair for target in targets) == 1 for pair in pairs)


def test_due_reminder_queues_while_limit_one_collision_backlog_advances(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    affected_user_id = affected_user.id
    preference = get_or_create_preferences(session, user=affected_user)
    preference.default_timed_rules_json = json.dumps(
        [
            {
                "kind": "offset",
                "amount": 15,
                "unit": "minutes",
                "channels": ["in_app"],
            }
        ],
        separators=(",", ":"),
        sort_keys=True,
    )
    preference.updated_at = ROLLING_PASS
    reminder = _create(
        session,
        parent,
        _write(
            members,
            title="Independent due reminder",
            start="2027-01-06T00:15",
            end="2027-01-06T00:45",
        ),
    )
    reminder.created_at = ROLLING_PASS
    session.flush()
    assert materialize_event_triggers(
        session, reminder, [affected_user], None, now=ROLLING_PASS
    ) == 1
    trigger = session.scalar(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.event_id == reminder.id,
            CalendarReminderTrigger.user_id == affected_user_id,
        )
    )
    assert trigger is not None
    assert trigger.due_at == ROLLING_PASS.replace(tzinfo=None)
    trigger_id = trigger.id
    reminder_id = reminder.id
    pairs = _seed_collision_pairs(session, parent, members, count=2)
    engine = session.get_bind()
    collision_deltas = []

    for minute in range(12):
        with _session(engine) as due:
            before = len(_conflicts(due))
            run_calendar_due_pass_in_session(
                due, now=ROLLING_PASS + timedelta(minutes=minute), limit=1
            )
            after = len(_conflicts(due))
            assert 0 <= after - before <= 1
            collision_deltas.append(after - before)
            due.commit()

    with _session(engine) as readback:
        queued_trigger = readback.get(CalendarReminderTrigger, trigger_id)
        assert queued_trigger is not None
        assert queued_trigger.state == "queued"
        assert queued_trigger.notification_id is not None
        upcoming = list(
            readback.scalars(
                select(Notification).where(
                    Notification.id == queued_trigger.notification_id
                )
            )
        )
        conflicts = _conflicts(readback)
        assert len(upcoming) == 1
        assert upcoming[0].category == "upcoming"
        assert upcoming[0].user_id == affected_user_id
        reminder_link = readback.get(CalendarNotificationLink, upcoming[0].id)
        assert reminder_link is not None
        assert reminder_link.user_id == affected_user_id
        assert reminder_link.event_id == reminder_id
        assert any(collision_deltas[1:])
        assert sum(collision_deltas) == len(pairs) == len(conflicts)
