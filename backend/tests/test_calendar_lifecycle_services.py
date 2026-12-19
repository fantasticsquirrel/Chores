from __future__ import annotations

from datetime import UTC, date, datetime, time
import json

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarEventSourceLink,
    CalendarEventTransportLeg,
    CalendarMutationReceipt,
)
from app.models.enums import UserRole
from app.schemas.calendar import EventChanges, EventWrite
from app.schemas.calendar_schedule import AvailabilityRequest
from app.services.calendar.access import (
    CalendarError,
    actor_member,
    pack_event,
    sync_household_members,
)
from app.services.calendar.availability import calculate_availability
from app.services.calendar.events import update_with_scope_no_commit
from app.services.calendar.writing import (
    canonical_request_hash,
    claim_idempotency_key,
    create_event_no_commit,
    update_event_no_commit,
)
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def lifecycle_db(tmp_path, monkeypatch):
    database_url = f"sqlite:///{tmp_path / 'calendar-lifecycle.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("SECRET_KEY", "l" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(database_url)
    with factory() as session:
        household = household_with_owner(session, name="Lifecycle home", timezone="UTC")
        parent = session.scalar(select(User).where(User.id == household.owner_user_id))
        child = Child(household_id=household.id, name="Sam", active=True)
        session.add(child)
        session.flush()
        child_user = User(
            household_id=household.id,
            email="lifecycle-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        session.add(child_user)
        service = ModuleService()
        service.ensure_catalog(session)
        service.set_household_access(
            session, household_id=household.id, module_key="calendar", enabled=True
        )
        sync_household_members(session, household_id=household.id)
        session.commit()
        yield factory, household.id, parent.id, child_user.id


def event_write(session, parent: User, child: User, *, recurring: bool = False) -> EventWrite:
    parent_member = actor_member(session, parent)
    child_member = actor_member(session, child)
    return EventWrite.model_validate(
        {
            "title": "Practice",
            "scope": "selected",
            "time": {
                "all_day": False,
                "start": "2027-01-05T09:00",
                "end": "2027-01-05T10:00",
                "timezone": "UTC",
            },
            "organizer_member_id": parent_member.id,
            "viewer_member_ids": [child_member.id],
            "participants": [{"member_id": child_member.id, "role": "required"}],
            "private_notes": "creator-only note",
            "directions_url": "https://example.test/private-directions",
            "tags": [],
            "recurrence": (
                {
                    "frequency": "weekly",
                    "weekdays": ["TU"],
                    "end": {"kind": "after_count", "count": 5},
                }
                if recurring
                else None
            ),
            "reminder_rules": [
                {"kind": "offset", "amount": 15, "unit": "minutes", "channels": ["in_app"]}
            ],
            "screen_publication": {"mode": "hidden"},
        }
    )


def test_title_update_preserves_replies_private_fields_and_link_metadata(lifecycle_db):
    factory, _, parent_id, child_id = lifecycle_db
    with factory() as session:
        parent = session.get(User, parent_id)
        child = session.get(User, child_id)
        event = create_event_no_commit(session, identity=parent, data=event_write(session, parent, child))
        session.flush()
        participant = session.scalar(
            select(CalendarEventParticipant).where(CalendarEventParticipant.event_id == event.id)
        )
        participant.response = "going"
        participant.response_comment = "private reply"
        session.add(
            CalendarEventSourceLink(
                event_id=event.id,
                household_id=event.household_id,
                kind="recipe",
                source_id="opaque-source",
                safe_label="Protected source",
                source_revision=7,
            )
        )
        session.commit()

        update_event_no_commit(
            session,
            event=event,
            identity=parent,
            data=EventChanges(title="Renamed practice"),
            expected_version=1,
        )
        session.commit()
        session.refresh(event)
        preserved = session.scalar(
            select(CalendarEventParticipant).where(CalendarEventParticipant.event_id == event.id)
        )
        link = session.scalar(
            select(CalendarEventSourceLink).where(CalendarEventSourceLink.event_id == event.id)
        )
        assert (preserved.response, preserved.response_comment) == ("going", "private reply")
        assert (event.private_notes, event.directions_url) == (
            "creator-only note",
            "https://example.test/private-directions",
        )
        assert (link.source_id, link.safe_label, link.source_revision) == (
            "opaque-source",
            "Protected source",
            "7",
        )


def test_scoped_parent_edit_keeps_child_creator_and_hidden_fields(lifecycle_db):
    factory, _, parent_id, child_id = lifecycle_db
    with factory() as session:
        parent = session.get(User, parent_id)
        child = session.get(User, child_id)
        child_member = actor_member(session, child)
        parent_member = actor_member(session, parent)
        write = event_write(session, parent, child, recurring=True).model_copy(
            update={
                "organizer_member_id": child_member.id,
                "viewer_member_ids": [parent_member.id],
            }
        )
        event = create_event_no_commit(session, identity=parent, data=write)
        event.created_by_member_id = child_member.id
        session.add(
            CalendarEventSourceLink(
                event_id=event.id,
                household_id=event.household_id,
                kind="recipe",
                source_id="child-protected-source",
                safe_label="Child source",
                source_revision="3",
            )
        )
        session.commit()
        override = update_with_scope_no_commit(
            session,
            event=event,
            identity=parent,
            changes=EventChanges(title="Parent changed shared title"),
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key="2027-01-12T09:00",
        )
        session.commit()
        assert override.created_by_member_id == child_member.id
        assert override.private_notes == "creator-only note"
        assert session.scalar(
            select(CalendarEventSourceLink).where(
                CalendarEventSourceLink.event_id == override.id,
                CalendarEventSourceLink.source_id == "child-protected-source",
            )
        ) is not None
        assert "private_notes" not in pack_event(
            session, event=override, actor=parent
        )
        assert pack_event(session, event=override, actor=child)[
            "private_notes"
        ] == "creator-only note"


def test_sqlite_conditional_version_claim_refreshes_identity_map(lifecycle_db):
    factory, _, parent_id, child_id = lifecycle_db
    with factory() as seed:
        parent = seed.get(User, parent_id)
        child = seed.get(User, child_id)
        event = create_event_no_commit(seed, identity=parent, data=event_write(seed, parent, child))
        seed.commit()
        event_id = event.id

    first = factory()
    second = factory()
    try:
        first_event = first.get(CalendarEvent, event_id)
        second_event = second.get(CalendarEvent, event_id)
        first_parent = first.get(User, parent_id)
        second_parent = second.get(User, parent_id)
        update_event_no_commit(
            first,
            event=first_event,
            identity=first_parent,
            data=EventChanges(title="First writer"),
            expected_version=1,
        )
        first.commit()
        assert first_event.version == 2
        with pytest.raises(CalendarError) as stale:
            update_event_no_commit(
                second,
                event=second_event,
                identity=second_parent,
                data=EventChanges(title="Second writer"),
                expected_version=1,
            )
        assert stale.value.code == "stale_version"
        second.rollback()
        second.refresh(second_event)
        assert (second_event.version, second_event.title) == (2, "First writer")
    finally:
        first.close()
        second.close()


def test_failed_operation_rollback_does_not_commit_pending_receipt(lifecycle_db):
    factory, household_id, parent_id, _ = lifecycle_db
    operation_id = "rolled-back-lifecycle-operation"
    with factory() as session:
        claim_idempotency_key(
            session,
            household_id=household_id,
            actor_user_id=parent_id,
            action="event.create",
            operation_id=operation_id,
            request_hash=canonical_request_hash({"candidate": "invalid"}),
        )
        session.rollback()
    with factory() as verification:
        assert verification.scalar(
            select(CalendarMutationReceipt).where(
                CalendarMutationReceipt.operation_id == operation_id
            )
        ) is None


def test_scoped_recurrence_requires_membership_and_preserves_remaining_count(lifecycle_db):
    factory, _, parent_id, child_id = lifecycle_db
    with factory() as session:
        parent = session.get(User, parent_id)
        child = session.get(User, child_id)
        event = create_event_no_commit(
            session, identity=parent, data=event_write(session, parent, child, recurring=True)
        )
        session.commit()
        with pytest.raises(CalendarError) as invalid:
            update_with_scope_no_commit(
                session,
                event=event,
                identity=parent,
                changes=EventChanges(title="Not an occurrence"),
                expected_version=1,
                edit_scope="occurrence",
                original_occurrence_key="2027-01-06T09:00",
            )
        assert invalid.value.code == "not_found"
        session.rollback()
        session.refresh(event)

        successor = update_with_scope_no_commit(
            session,
            event=event,
            identity=parent,
            changes=EventChanges(title="Future practice"),
            expected_version=1,
            edit_scope="following",
            original_occurrence_key="2027-01-19T09:00:00",
        )
        session.commit()
        successor_end = json.loads(successor.recurrence_json)["end"]
        assert (successor_end["kind"], successor_end["count"]) == (
            "after_count",
            3,
        )
        assert successor.start_local == "2027-01-19T09:00"


def test_transport_only_driver_is_included_in_availability(lifecycle_db):
    factory, household_id, parent_id, child_id = lifecycle_db
    with factory() as session:
        parent = session.get(User, parent_id)
        child = session.get(User, child_id)
        parent_member = actor_member(session, parent)
        child_member = actor_member(session, child)
        event = create_event_no_commit(session, identity=parent, data=event_write(session, parent, child))
        session.add(
            CalendarEventTransportLeg(
                event_id=event.id,
                household_id=household_id,
                driver_member_id=parent_member.id,
                kind="dropoff",
                start_local="2027-01-05T08:30",
                end_local="2027-01-05T09:00",
                timezone="UTC",
                resource_ids_json="[]",
            )
        )
        session.flush()
        request = AvailabilityRequest(
            required_member_ids=[parent_member.id],
            optional_member_ids=[],
            resource_ids=[],
            driver_member_ids=[],
            duration_minutes=30,
            window_start=date(2027, 1, 5),
            window_end=date(2027, 1, 6),
            timezone="UTC",
            earliest_local_time=time(8, 30),
            latest_local_time=time(10),
            preferred_weekdays=[],
            step_minutes=15,
            buffer_before_minutes=0,
            buffer_after_minutes=0,
        )
        result = calculate_availability(session, parent, request)
        assert any(item["reason"] == "travel" for item in result["conflicts"])
        assert child_member.id not in {
            item.get("subject_id") for item in result["conflicts"]
        }


def test_recurring_write_accepts_only_current_preview_token(lifecycle_db):
    factory, household_id, parent_id, child_id = lifecycle_db
    with factory() as session:
        parent = session.get(User, parent_id)
        child = session.get(User, child_id)
        parent_member = actor_member(session, parent)
        child_member = actor_member(session, child)
        busy = CalendarEvent(
            household_id=household_id,
            created_by_member_id=parent_member.id,
            organizer_member_id=parent_member.id,
            scope="selected",
            title="Later conflict",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2027-01-06T09:00",
            end_local="2027-01-06T10:00",
            timezone="UTC",
            start_utc=datetime(2027, 1, 6, 9, tzinfo=UTC),
            end_utc=datetime(2027, 1, 6, 10, tzinfo=UTC),
            tags_json="[]",
            screen_mode="hidden",
            version=1,
        )
        session.add(busy)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=busy.id,
                household_id=household_id,
                member_id=child_member.id,
                role="required",
                response="going",
            )
        )
        session.commit()
        request = AvailabilityRequest(
            required_member_ids=[child_member.id],
            optional_member_ids=[],
            resource_ids=[],
            driver_member_ids=[],
            duration_minutes=60,
            window_start=date(2027, 1, 5),
            window_end=date(2027, 1, 8),
            timezone="UTC",
            earliest_local_time=time(9),
            latest_local_time=time(10),
            preferred_weekdays=[],
            step_minutes=15,
            buffer_before_minutes=0,
            buffer_after_minutes=0,
            recurrence={
                "frequency": "daily",
                "end": {"kind": "after_count", "count": 3},
            },
        )
        preview = calculate_availability(session, parent, request)
        candidate = event_write(session, parent, child).model_copy(
            update={
                "recurrence": request.recurrence,
            }
        )
        accepted = create_event_no_commit(
            session,
            identity=parent,
            data=candidate,
            conflict_acknowledgement_token=preview[
                "conflict_acknowledgement_token"
            ],
        )
        session.commit()
        assert accepted.version == 1
        with pytest.raises(CalendarError) as changed:
            create_event_no_commit(
                session,
                identity=parent,
                data=candidate.model_copy(update={"title": "Second candidate"}),
                conflict_acknowledgement_token=preview[
                    "conflict_acknowledgement_token"
                ],
            )
        assert changed.value.code == "conflict_changed"
        session.rollback()
