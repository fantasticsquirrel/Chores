from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
import json
from threading import Barrier
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select

from app.api.calendar import event_detail
from app.models.calendar import (
    CalendarEvent,
    CalendarMember,
    CalendarRecurrenceException,
)
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.calendar_requests import CalendarRequest
from app.models.identity import User
from app.models.notifications import Notification
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar import requests as requests_service
from app.services.calendar.access import CalendarError, pack_event
from app.services.calendar.alerts import record_request_outcome
from app.services.calendar.events import update_with_scope_no_commit
from app.services.calendar.read import read_authorized_range
from app.services.calendar.requests import (
    RequestDecision,
    StaleRequestVersion,
    create_request_no_commit,
    decide_request_no_commit,
)
from app.services.calendar.requests_publication import (
    publish_approved_request,
    validate_request_source_for_approval,
)
from app.services.calendar.writing import create_event_no_commit, update_event_no_commit
from test_calendar_requests_integration import actor_for, approval_race_db


OCCURRENCE_KEY = "2027-01-12T16:00"
REQUEST_NOW = datetime(2027, 1, 4, 10, tzinfo=ZoneInfo("Europe/Berlin"))


@pytest.fixture(autouse=True)
def deterministic_request_clock(
    monkeypatch: pytest.MonkeyPatch,
    approval_race_db,
) -> None:
    _ = approval_race_db

    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return REQUEST_NOW.replace(tzinfo=None)
            return REQUEST_NOW.astimezone(tz)

    monkeypatch.setattr(requests_service, "datetime", FrozenDateTime)


def _create_occurrence_request(session):
    child = session.get(User, 3)
    child_member = session.scalar(
        select(CalendarMember).where(CalendarMember.child_id == child.child_id)
    )
    parent_member = session.scalar(
        select(CalendarMember).where(CalendarMember.user_id == 1)
    )
    sibling = session.get(User, 4)
    sibling_member = session.scalar(
        select(CalendarMember).where(CalendarMember.child_id == sibling.child_id)
    )
    source = create_event_no_commit(
        session,
        actor=child,
        record_alerts=False,
        data=EventWrite.model_validate(
            {
                "title": "Private weekly swim",
                "scope": "personal",
                "time": {
                    "all_day": False,
                    "start": "2027-01-05T16:00",
                    "end": "2027-01-05T17:00",
                    "timezone": "Europe/Berlin",
                },
                "organizer_member_id": child_member.id,
                "viewer_member_ids": [],
                "participants": [
                    {"member_id": child_member.id, "role": "required"}
                ],
                "guests": [],
                "description": "Private series description",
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
                    "end": {"kind": "after_count", "count": 4},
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
        ),
    )
    request = create_request_no_commit(
        session,
        actor=actor_for(child, child_member),
        operation_id="occurrence-promotion-request",
        kind="promote_event",
        proposal={
            "title": "Family swim",
            "time": {
                "all_day": False,
                "start": "2027-01-12T18:00",
                "end": "2027-01-12T19:30",
                "timezone": "Europe/Berlin",
            },
            "requested_scope": "selected",
            "suggested_member_ids": [
                child_member.id,
                parent_member.id,
                sibling_member.id,
            ],
            "duration_minutes": 90,
            "public_description": "Approved public plan",
            "needs_ride": False,
            "recurrence": None,
            "private_fields_present": True,
        },
        requester_note="Parents only decision context",
        expires_at=datetime(2027, 1, 12, 17, tzinfo=UTC),
        source_event_id=source.id,
        source_event_version=source.version,
        original_occurrence_key=OCCURRENCE_KEY,
        recurrence_scope="occurrence",
    ).request
    session.flush()
    return child, sibling, source, request


def _approve(session, parent: User, request: CalendarRequest, operation_id: str):
    parent_member = session.scalar(
        select(CalendarMember).where(CalendarMember.user_id == parent.id)
    )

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

    return decide_request_no_commit(
        session,
        actor=actor_for(parent, parent_member),
        request=request,
        expected_version=1,
        operation_id=operation_id,
        decision=RequestDecision(
            decision="approve", source_event_expected_version=1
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


def test_parent_approval_detaches_one_public_occurrence_without_opening_private_root(
    approval_race_db,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        child, sibling, source, request = _create_occurrence_request(session)
        source_id = source.id
        request_id = request.id
        session.commit()

        source = session.get(CalendarEvent, source_id)
        parent = session.get(User, 1)
        with pytest.raises(CalendarError) as ordinary_edit:
            update_with_scope_no_commit(
                session,
                event=source,
                identity=parent,
                changes=EventChanges(
                    scope="selected",
                    viewer_member_ids=[
                        item.id
                        for item in session.scalars(
                            select(CalendarMember).where(
                                CalendarMember.household_id == 1
                            )
                        )
                    ],
                ),
                expected_version=1,
                edit_scope="occurrence",
                original_occurrence_key=OCCURRENCE_KEY,
            )
        assert ordinary_edit.value.code == "validation_error"
        session.rollback()

        request = session.get(CalendarRequest, request_id)
        approved = _approve(
            session,
            session.get(User, 1),
            request,
            "occurrence-promotion-approval",
        )
        published_id = approved.published_event["id"]
        session.commit()

        source = session.get(CalendarEvent, source_id)
        published = session.get(CalendarEvent, published_id)
        assert published.id != source.id
        assert published.series_parent_id is None
        assert published.recurrence_json is None
        assert published.created_by_member_id == source.created_by_member_id
        assert published.start_local == "2027-01-12T18:00"
        assert published.end_local == "2027-01-12T19:30"
        assert source.version == 2
        recurrence_end = json.loads(source.recurrence_json)["end"]
        assert recurrence_end["kind"] == "after_count"
        assert recurrence_end["count"] == 4
        exception = session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == source.id,
                CalendarRecurrenceException.original_occurrence_key == OCCURRENCE_KEY,
            )
        )
        assert exception.action == "cancel"
        assert exception.override_event_id is None

        creator_payload = pack_event(session, event=published, actor=child)
        assert creator_payload["private_notes"] == "Bring the private locker key"
        assert creator_payload["directions_url"].endswith("/route")
        assert creator_payload["meeting_url"].endswith("/call")
        assert creator_payload["reminder_rules"][0]["amount"] == 30
        sibling_payload = pack_event(session, event=published, actor=sibling)
        assert sibling_payload["title"] == "Family swim"
        assert sibling_payload["description"] == "Approved public plan"
        assert "place" not in sibling_payload
        assert sibling_payload["tags"] == []
        assert source.created_by_member_id in {
            item["member_id"] for item in sibling_payload["participants"]
        }
        assert {
            "private_notes",
            "directions_url",
            "meeting_url",
            "reminder_rules",
        }.isdisjoint(sibling_payload)
        direct_detail = event_detail(
            published.id,
            original_occurrence_key=None,
            actor=sibling,
            session=session,
        )
        assert direct_detail["event"]["id"] == published.id
        assert direct_detail["event"]["title"] == "Family swim"
        with pytest.raises(CalendarError) as private_root:
            event_detail(
                source.id,
                original_occurrence_key=None,
                actor=sibling,
                session=session,
            )
        assert private_root.value.code == "not_found"

        child_range = read_authorized_range(
            session,
            identity=child,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 5, tzinfo=UTC),
        )["occurrences"]
        assert [(row["event_id"], row["display_start"]) for row in child_range] == [
            (source.id, "2027-01-05T16:00"),
            (published.id, "2027-01-12T18:00"),
            (source.id, "2027-01-19T16:00"),
            (source.id, "2027-01-26T16:00"),
        ]
        sibling_range = read_authorized_range(
            session,
            identity=sibling,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 5, tzinfo=UTC),
        )["occurrences"]
        assert [row["event_id"] for row in sibling_range] == [published.id]

        published_triggers = session.scalars(
            select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.event_id == published.id
            )
        ).all()
        private_due = published.start_utc - timedelta(minutes=30)
        assert {
            row.user_id for row in published_triggers if row.due_at == private_due
        } == {child.id}
        assert next(
            row for row in published_triggers if row.user_id == sibling.id
        ).due_at == published.start_utc - timedelta(minutes=15)
        sibling_links = session.scalars(
            select(CalendarNotificationLink)
            .join(Notification, Notification.id == CalendarNotificationLink.notification_id)
            .where(Notification.user_id == sibling.id)
        ).all()
        assert all(row.event_id != source.id for row in sibling_links)

        updated = update_event_no_commit(
            session,
            event=published,
            actor=parent,
            data=EventChanges(title="Updated family swim"),
            expected_version=published.version,
            record_alerts=False,
        )
        assert pack_event(session, event=updated, actor=sibling)["title"] == (
            "Updated family swim"
        )


def test_occurrence_promotion_replay_stale_and_existing_exception_are_safe(
    approval_race_db,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        session.commit()
        request = session.get(CalendarRequest, request_id)
        parent = session.get(User, 1)
        approved = _approve(session, parent, request, "safe-approval")
        published_id = approved.published_event["id"]
        session.commit()

        request = session.get(CalendarRequest, request_id)
        replay = _approve(session, parent, request, "safe-approval")
        assert replay.replayed is True
        assert replay.published_event["id"] == published_id
        assert session.scalar(select(func.count(CalendarEvent.id))) == 3

        source = session.get(CalendarEvent, source_id)
        assert source.version == 2
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id,
                CalendarRecurrenceException.original_occurrence_key == OCCURRENCE_KEY,
            )
        ) == 1
@pytest.mark.parametrize("occurrence_key", [None, "not-a-date", "2027-01-13T16:00"])
def test_occurrence_promotion_invalid_keys_roll_back_request_and_source(
    approval_race_db,
    occurrence_key: str | None,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        request.original_occurrence_key = occurrence_key
        session.commit()
        event_count = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises(CalendarError) as rejected:
            _approve(
                session,
                session.get(User, 1),
                session.get(CalendarRequest, request_id),
                f"invalid-key-{occurrence_key}",
            )
        assert rejected.value.code in {"validation_error", "not_found"}
        session.rollback()
        stored_request = session.get(CalendarRequest, request_id)
        stored_source = session.get(CalendarEvent, source_id)
        assert stored_request.state == "pending" and stored_request.version == 1
        assert stored_source.version == 1
        assert session.scalar(select(func.count(CalendarEvent.id))) == event_count
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id
            )
        ) == 0


@pytest.mark.parametrize("source_case", ["cancelled", "existing_override", "stale"])
def test_occurrence_promotion_rejects_changed_source_without_partial_publication(
    approval_race_db,
    source_case: str,
) -> None:
    factory, fixture_ids = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        if source_case == "cancelled":
            source.status = "cancelled"
        elif source_case == "existing_override":
            session.add(
                CalendarRecurrenceException(
                    event_id=source.id,
                    household_id=source.household_id,
                    original_occurrence_key=OCCURRENCE_KEY,
                    action="override",
                    override_event_id=fixture_ids["event_id"],
                )
            )
        else:
            source.version = 2
        session.commit()
        event_count = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises((CalendarError, StaleRequestVersion)):
            _approve(
                session,
                session.get(User, 1),
                session.get(CalendarRequest, request_id),
                f"changed-source-{source_case}",
            )
        session.rollback()
        stored_request = session.get(CalendarRequest, request_id)
        assert stored_request.state == "pending" and stored_request.version == 1
        assert stored_request.published_event_id is None
        assert session.scalar(select(func.count(CalendarEvent.id))) == event_count


def test_two_parents_concurrently_promote_one_occurrence_once(
    approval_race_db,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id, request_id = source.id, request.id
        session.commit()
    barrier = Barrier(2)

    def approve(parent_id: int, operation_id: str) -> str:
        with factory() as session:
            barrier.wait(timeout=10)
            try:
                _approve(
                    session,
                    session.get(User, parent_id),
                    session.get(CalendarRequest, request_id),
                    operation_id,
                )
                session.commit()
                return "approved"
            except StaleRequestVersion:
                session.rollback()
                return "stale"

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(
            pool.map(
                lambda values: approve(*values),
                ((1, "concurrent-one"), (2, "concurrent-two")),
            )
        )
    assert sorted(outcomes) == ["approved", "stale"]
    with factory() as session:
        request = session.get(CalendarRequest, request_id)
        assert request.state == "approved"
        assert request.published_event_id is not None
        assert session.scalar(
            select(func.count(CalendarEvent.id)).where(
                CalendarEvent.id == request.published_event_id
            )
        ) == 1
        assert session.scalar(
            select(func.count(CalendarRecurrenceException.id)).where(
                CalendarRecurrenceException.event_id == source_id,
                CalendarRecurrenceException.original_occurrence_key == OCCURRENCE_KEY,
            )
        ) == 1
