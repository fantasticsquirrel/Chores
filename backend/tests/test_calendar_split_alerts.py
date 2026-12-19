from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import (
    CalendarEvent,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.calendar_requests import CalendarRequest
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.notifications import Notification
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.access import pack_event
from app.services.calendar.alert_materialization import refresh_due_window_no_commit
from app.services.calendar.alert_roots import live_alert_root_predicate
from app.services.calendar.alerts import record_request_outcome
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.events import cancel_event_no_commit, update_with_scope_no_commit
from app.services.calendar.read import read_authorized_range
from app.services.calendar.requests import (
    RequestActor,
    RequestDecision,
    create_request_no_commit,
    decide_request_no_commit,
)
from app.services.calendar.requests_publication import (
    publish_approved_request,
    validate_request_source_for_approval,
)
from app.services.calendar.writing import create_event_no_commit
from app.services.modules import ModuleService


_ = ALL_MODELS

PARENT_MEMBER_ID = "11111111-1111-1111-1111-111111111111"
CHILD_MEMBER_ID = "22222222-2222-2222-2222-222222222222"
SPLIT_KEY = "2027-01-19T16:00"
ACTIVE_OVERRIDE_KEY = "2027-01-26T16:00"
CANCELLED_OVERRIDE_KEY = "2027-02-02T16:00"


@pytest.fixture
def calendar_session(tmp_path: Path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'calendar-split-alerts.sqlite'}", future=True
    )
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False, expire_on_commit=False) as session:
        household = Household(
            id=1,
            name="Split alert home",
            timezone="UTC",
            owner_user_id=1,
        )
        parent = User(
            id=1,
            household_id=1,
            email="parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT_ADMIN,
            active=True,
        )
        child_record = Child(id=1, household_id=1, name="Alex", active=True)
        session.add(household)
        session.flush()
        session.add_all((parent, child_record))
        session.flush()
        child = User(
            id=2,
            household_id=1,
            email="alex@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child_record.id,
            active=True,
        )
        session.add(child)
        session.flush()
        session.add_all(
            (
                CalendarMember(
                    id=PARENT_MEMBER_ID,
                    household_id=1,
                    kind="parent",
                    user_id=parent.id,
                    display_name="Parent",
                    accent="#112233",
                ),
                CalendarMember(
                    id=CHILD_MEMBER_ID,
                    household_id=1,
                    kind="child",
                    child_id=child_record.id,
                    display_name="Alex",
                    accent="#445566",
                ),
            )
        )
        ModuleService().ensure_catalog(session)
        ModuleService().set_household_access(
            session,
            household_id=1,
            module_key="calendar",
            enabled=True,
        )
        session.flush()
        yield session
    engine.dispose()


def _series_write(*, title: str, start: str = "2027-01-05T16:00") -> EventWrite:
    start_value = datetime.fromisoformat(start)
    return EventWrite.model_validate(
        {
            "title": title,
            "scope": "personal",
            "time": {
                "all_day": False,
                "start": start,
                "end": (start_value + timedelta(hours=1)).isoformat(timespec="minutes"),
                "timezone": "UTC",
            },
            "organizer_member_id": CHILD_MEMBER_ID,
            "viewer_member_ids": [],
            "participants": [{"member_id": CHILD_MEMBER_ID, "role": "required"}],
            "guests": [],
            "description": "Creator-visible routine",
            "private_notes": "Bring the private locker key",
            "place": "Private pool entrance",
            "directions_url": "https://private.example.test/route",
            "meeting_url": "https://private.example.test/call",
            "tags": ["private-series"],
            "busy_mode": "busy",
            "recurrence": {
                "frequency": "weekly",
                "interval": 1,
                "weekdays": ["TU"],
                "end": {"kind": "after_count", "count": 8},
            },
            "transport_legs": [],
            "resource_reservations": [],
            "reminder_rules": [
                {
                    "kind": "offset",
                    "amount": 30,
                    "unit": "minutes",
                    "channels": ["in_app"],
                }
            ],
            "screen_publication": {"mode": "hidden"},
            "source_links": [],
        }
    )


def _create_series(
    session: Session,
    child: User,
    title: str,
    *,
    start: str = "2027-01-05T16:00",
) -> CalendarEvent:
    return create_event_no_commit(
        session,
        actor=child,
        data=_series_write(title=title, start=start),
        record_alerts=False,
    )


def _split_series(
    session: Session,
    *,
    root: CalendarEvent,
    actor: User,
    title: str,
) -> CalendarEvent:
    return update_with_scope_no_commit(
        session,
        event=root,
        identity=actor,
        changes=EventChanges(title=title),
        expected_version=root.version,
        edit_scope="following",
        original_occurrence_key=SPLIT_KEY,
    )


def _request_actor(user: User, member_id: str, display_name: str) -> RequestActor:
    return RequestActor(
        user.household_id,
        user.id,
        user.role.value,
        member_id,
        display_name,
        "#445566" if user.role == UserRole.CHILD else "#112233",
        True,
    )


@pytest.mark.parametrize(
    ("split_actor_id", "successor_status"),
    [(2, "confirmed"), (1, "tentative")],
    ids=["child-confirmed", "supervising-parent-tentative"],
)
def test_split_successor_refreshes_and_delivers_without_non_live_or_override_roots(
    calendar_session: Session,
    split_actor_id: int,
    successor_status: str,
) -> None:
    session = calendar_session
    child = session.get(User, 2)
    actor = session.get(User, split_actor_id)
    assert child is not None and actor is not None

    root = _create_series(session, child, "Private weekly swim")
    successor = _split_series(
        session,
        root=root,
        actor=actor,
        title="Private weekly swim, later",
    )
    successor.status = successor_status

    active_override = update_with_scope_no_commit(
        session,
        event=successor,
        identity=actor,
        changes=EventChanges(title="Private weekly swim, moved lane"),
        expected_version=successor.version,
        edit_scope="occurrence",
        original_occurrence_key=ACTIVE_OVERRIDE_KEY,
    )
    cancelled_override = update_with_scope_no_commit(
        session,
        event=successor,
        identity=actor,
        changes=EventChanges(title="Private weekly swim, later cancelled"),
        expected_version=successor.version,
        edit_scope="occurrence",
        original_occurrence_key=CANCELLED_OVERRIDE_KEY,
    )
    cancel_event_no_commit(
        session,
        event=successor,
        identity=actor,
        expected_version=successor.version,
        edit_scope="occurrence",
        original_occurrence_key=CANCELLED_OVERRIDE_KEY,
    )
    cancelled_marker = session.scalar(
        select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == successor.id,
            CalendarRecurrenceException.original_occurrence_key
            == CANCELLED_OVERRIDE_KEY,
        )
    )
    assert cancelled_marker is not None
    assert cancelled_marker.action == "cancel"
    assert cancelled_marker.override_event_id == cancelled_override.id

    cancelled = _create_series(
        session, child, "Cancelled root", start="2027-01-05T10:00"
    )
    cancelled.status = "cancelled"
    trashed_tentative = _create_series(
        session, child, "Trashed tentative root", start="2027-01-05T12:00"
    )
    trashed_tentative.status = "tentative"
    trashed_tentative.deleted_at = datetime(2026, 12, 31, tzinfo=UTC)
    trashed_tentative.recoverable_until = datetime(2027, 1, 30, tzinfo=UTC)
    session.flush()

    live_root_ids = set(
        session.scalars(
            select(CalendarEvent.id).where(live_alert_root_predicate())
        ).all()
    )
    assert successor.id in live_root_ids
    assert active_override.id not in live_root_ids
    assert cancelled_override.id not in live_root_ids
    assert cancelled.id not in live_root_ids
    assert trashed_tentative.id not in live_root_ids

    delivery_time = datetime(2027, 1, 19, 15, 30, tzinfo=UTC)
    refresh_due_window_no_commit(session, now=delivery_time, limit=500)

    successor_triggers = session.scalars(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.event_id == successor.id,
            CalendarReminderTrigger.kind == "upcoming",
            CalendarReminderTrigger.state.in_(
                ("scheduled", "processing", "queued", "dismissed")
            ),
        )
    ).all()
    assert {row.user_id for row in successor_triggers} == {child.id}
    successor_keys = {row.original_occurrence_key for row in successor_triggers}
    assert SPLIT_KEY in successor_keys
    assert ACTIVE_OVERRIDE_KEY in successor_keys
    assert CANCELLED_OVERRIDE_KEY not in successor_keys
    assert all(
        row.event_id not in {active_override.id, cancelled_override.id}
        for row in session.scalars(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.state.in_(
                    ("scheduled", "processing", "queued", "dismissed")
                )
            )
        ).all()
    )
    assert all(
        row.event_id not in {cancelled.id, trashed_tentative.id}
        for row in session.scalars(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.state.in_(
                    ("scheduled", "processing", "queued", "dismissed")
                )
            )
        ).all()
    )

    counts = run_calendar_due_pass_in_session(
        session,
        now=delivery_time,
        limit=500,
    )
    assert counts["queued"] == 1
    delivered = session.scalars(
        select(Notification)
        .join(
            CalendarNotificationLink,
            CalendarNotificationLink.notification_id == Notification.id,
        )
        .where(
            Notification.category == "upcoming",
            CalendarNotificationLink.event_id == successor.id,
            CalendarNotificationLink.original_occurrence_key == SPLIT_KEY,
        )
    ).all()
    assert [(row.user_id, row.title) for row in delivered] == [
        (child.id, "Upcoming calendar item")
    ]


def test_approved_successor_occurrence_detaches_once_and_keeps_private_delivery(
    calendar_session: Session,
) -> None:
    session = calendar_session
    parent = session.get(User, 1)
    child = session.get(User, 2)
    assert parent is not None and child is not None

    root = _create_series(session, child, "Private weekly swim")
    successor = _split_series(
        session,
        root=root,
        actor=child,
        title="Private weekly swim, later",
    )
    successor_id = successor.id
    request = create_request_no_commit(
        session,
        actor=_request_actor(child, CHILD_MEMBER_ID, "Alex"),
        operation_id="split-successor-promotion-request",
        kind="promote_event",
        proposal={
            "title": "Family swim",
            "time": {
                "all_day": False,
                "start": "2027-01-26T18:00",
                "end": "2027-01-26T19:30",
                "timezone": "UTC",
            },
            "requested_scope": "selected",
            "suggested_member_ids": [CHILD_MEMBER_ID, PARENT_MEMBER_ID],
            "duration_minutes": 90,
            "public_description": "Approved public plan",
            "needs_ride": False,
            "recurrence": None,
            "private_fields_present": True,
        },
        requester_note="Parents only decision context",
        expires_at=datetime(2027, 1, 25, 17, tzinfo=UTC),
        source_event_id=successor.id,
        source_event_version=successor.version,
        original_occurrence_key=ACTIVE_OVERRIDE_KEY,
        recurrence_scope="occurrence",
    ).request

    def publish(data, source_id, source_version, token):
        validate_request_source_for_approval(
            session,
            parent,
            requester_user_id=request.requester_user_id,
            requester_member_id=request.requester_member_id,
            kind=request.kind,
            source_event_id=source_id,
            source_event_version=source_version,
        )
        return publish_approved_request(
            session,
            actor=parent,
            kind=request.kind,
            recurrence_scope=request.recurrence_scope,
            original_occurrence_key=request.original_occurrence_key,
            event_data=data,
            source_event_id=source_id,
            source_expected_version=source_version,
            conflict_token=token,
        )

    approved = decide_request_no_commit(
        session,
        actor=_request_actor(parent, PARENT_MEMBER_ID, "Parent"),
        request=request,
        expected_version=1,
        operation_id="split-successor-promotion-approval",
        decision=RequestDecision(
            decision="approve",
            source_event_expected_version=successor.version,
        ),
        publish_event=publish,
        record_notice=lambda row, outcome, event: record_request_outcome(
            session,
            household_id=parent.household_id,
            actor=parent,
            request=row,
            outcome=outcome,
            published_event=event,
        ),
    )
    detached = session.get(CalendarEvent, approved.published_event["id"])
    assert detached is not None
    assert detached.series_parent_id is None
    assert detached.recurrence_json is None
    assert detached.scope == "selected"
    assert detached.created_by_member_id == CHILD_MEMBER_ID

    detached_rows = session.scalars(
        select(CalendarEvent).where(
            CalendarEvent.household_id == 1,
            CalendarEvent.id.not_in({root.id, successor_id}),
            CalendarEvent.recurrence_json.is_(None),
        )
    ).all()
    assert [row.id for row in detached_rows] == [detached.id]
    marker = session.scalar(
        select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == successor_id,
            CalendarRecurrenceException.original_occurrence_key
            == ACTIVE_OVERRIDE_KEY,
        )
    )
    assert marker is not None
    assert marker.action == "cancel"
    assert marker.override_event_id is None

    child_payload = pack_event(session, event=detached, actor=child)
    parent_payload = pack_event(session, event=detached, actor=parent)
    assert child_payload["private_notes"] == "Bring the private locker key"
    assert child_payload["directions_url"].endswith("/route")
    assert child_payload["meeting_url"].endswith("/call")
    assert {
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
    }.isdisjoint(parent_payload)

    child_range = read_authorized_range(
        session,
        identity=child,
        range_start=datetime(2027, 1, 18, tzinfo=UTC),
        range_end=datetime(2027, 2, 10, tzinfo=UTC),
    )["occurrences"]
    assert [(row["event_id"], row["display_start"]) for row in child_range] == [
        (successor_id, "2027-01-19T16:00"),
        (detached.id, "2027-01-26T18:00"),
        (successor_id, "2027-02-02T16:00"),
        (successor_id, "2027-02-09T16:00"),
    ]

    delivery_time = datetime(2027, 1, 19, 15, 30, tzinfo=UTC)
    refresh_due_window_no_commit(session, now=delivery_time, limit=500)
    private_triggers = session.scalars(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.event_id == successor_id,
            CalendarReminderTrigger.kind == "upcoming",
        )
    ).all()
    assert {row.user_id for row in private_triggers} == {child.id}
    private_keys = {row.original_occurrence_key for row in private_triggers}
    assert SPLIT_KEY in private_keys
    assert ACTIVE_OVERRIDE_KEY not in private_keys
    assert "2027-02-02T16:00" in private_keys

    counts = run_calendar_due_pass_in_session(
        session,
        now=delivery_time,
        limit=500,
    )
    assert counts["queued"] == 1
    delivered = session.scalars(
        select(Notification)
        .join(
            CalendarNotificationLink,
            CalendarNotificationLink.notification_id == Notification.id,
        )
        .where(
            Notification.category == "upcoming",
            CalendarNotificationLink.event_id == successor_id,
            CalendarNotificationLink.original_occurrence_key == SPLIT_KEY,
        )
    ).all()
    assert [row.user_id for row in delivered] == [child.id]
