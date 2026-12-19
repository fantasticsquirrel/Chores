from __future__ import annotations

from datetime import UTC, date, datetime, time

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import CalendarEvent
from app.models.calendar_alerts import CalendarReminderTrigger
from app.models.enums import UserRole
from app.schemas.calendar import (
    CreateResourceRequest,
    EventChanges,
    EventWrite,
    UpdateResourceRequest,
)
from app.schemas.calendar_schedule import AvailabilityRequest
from app.services.calendar.access import (
    CalendarError,
    actor_member,
    pack_event,
    sync_household_members,
)
from app.services.calendar.availability import calculate_availability
from app.services.calendar.read import (
    fetch_internal_occurrences,
    fetch_household_occurrences,
    find_event_occurrence,
    read_authorized_range,
)
from app.services.calendar.resources import (
    create_resource_no_commit,
    delete_resource_no_commit,
    list_resources,
    pack_resource,
    update_resource_no_commit,
)
from app.services.calendar.events import (
    cancel_event_no_commit,
    duplicate_event_no_commit,
    recurrence_impact,
    update_with_scope_no_commit,
)
from app.services.calendar.writing import (
    canonical_request_hash,
    claim_idempotency_key,
    create_event_no_commit,
    delete_event_no_commit,
    finish_idempotency_key,
    restore_event_no_commit,
    set_rsvp_no_commit,
    update_event_no_commit,
)
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


def test_core_event_service_visibility_versions_rsvp_and_recovery(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-core.db'}")
    monkeypatch.setenv("SECRET_KEY", "s" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Home", timezone="Europe/Berlin")
        sam = Child(household_id=household.id, name="Sam", active=True)
        jo = Child(household_id=household.id, name="Jo", active=True)
        session.add_all((sam, jo))
        session.flush()
        parent = User(
            household_id=household.id,
            email="parent@example.test",
            password_hash="not-used",
            role=UserRole.PARENT,
        )
        other_parent = User(
            household_id=household.id,
            email="other-parent@example.test",
            password_hash="not-used",
            role=UserRole.PARENT,
        )
        sam_user = User(
            household_id=household.id,
            email="sam@example.test",
            password_hash="not-used",
            role=UserRole.CHILD,
            child_id=sam.id,
        )
        jo_user = User(
            household_id=household.id,
            email="jo@example.test",
            password_hash="not-used",
            role=UserRole.CHILD,
            child_id=jo.id,
        )
        session.add_all((parent, other_parent, sam_user, jo_user))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session, household_id=household.id, module_key="calendar", enabled=True
        )
        sync_household_members(session, household_id=household.id)
        parent_member = actor_member(session, parent)
        sam_member = actor_member(session, sam_user)

        write = EventWrite.model_validate(
            {
                "title": "Library club",
                "scope": "selected",
                "time": {
                    "all_day": False,
                    "start": "2026-12-22T15:30",
                    "end": "2026-12-22T17:00",
                    "timezone": "Europe/Berlin",
                },
                "organizer_member_id": parent_member.id,
                "viewer_member_ids": [sam_member.id],
                "participants": [{"member_id": sam_member.id, "role": "required"}],
                "guests": [],
                "private_notes": "Private pickup note",
                "tags": ["school"],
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
        event = create_event_no_commit(session, identity=parent, data=write)
        session.flush()
        parent_payload = pack_event(session, event=event, actor=parent)
        assert parent_payload["private_notes"] == "Private pickup note"
        other_parent_payload = pack_event(
            session, event=event, actor=other_parent
        )
        assert "private_notes" not in other_parent_payload
        assert "reminder_rules" not in other_parent_payload
        assert parent_payload["reminder_rules"][0]["amount"] == 30
        child_initial = pack_event(session, event=event, actor=sam_user)
        assert "private_notes" not in child_initial
        assert "reminder_rules" not in child_initial
        try:
            pack_event(session, event=event, actor=jo_user)
        except CalendarError as exc:
            assert exc.code == "not_found"
        else:
            raise AssertionError("A sibling must not see a selected event")

        page = read_authorized_range(
            session,
            identity=sam_user,
            range_start=datetime(2026, 12, 1, tzinfo=UTC),
            range_end=datetime(2027, 1, 1, tzinfo=UTC),
        )
        assert [item["event_id"] for item in page["occurrences"]] == [event.id]

        overlapping_data = write.model_dump(mode="json")
        overlapping_data.update({"title": "Free overlap", "busy_mode": "free"})
        overlapping = create_event_no_commit(
            session,
            identity=parent,
            data=EventWrite.model_validate(overlapping_data),
        )
        overlapping.busy_mode = "busy"
        session.flush()
        conflicting = read_authorized_range(
            session,
            identity=parent,
            range_start=datetime(2026, 12, 1, tzinfo=UTC),
            range_end=datetime(2027, 1, 1, tzinfo=UTC),
            conflict=True,
        )["occurrences"]
        assert {item["event_id"] for item in conflicting} == {
            event.id,
            overlapping.id,
        }
        assert all(item["has_conflict"] for item in conflicting)
        overlapping.busy_mode = "free"
        session.flush()

        update_event_no_commit(
            session,
            event=event,
            identity=parent,
            data=EventChanges(title="Library and makers club"),
            expected_version=1,
        )
        assert event.version == 2
        set_rsvp_no_commit(
            session,
            event=event,
            identity=sam_user,
            response="going",
            private_comment="See you there",
            expected_version=2,
        )
        assert event.version == 3
        child_payload = pack_event(session, event=event, actor=sam_user)
        assert child_payload["participants"][0]["response_comment"] == "See you there"

        delete_event_no_commit(
            session, event=event, identity=parent, expected_version=3
        )
        assert event.status == "deleted" and event.version == 4
        restore_event_no_commit(
            session, event=event, identity=parent, expected_version=4
        )
        assert event.status == "confirmed" and event.version == 5

        recurring_data = write.model_dump(mode="json")
        recurring_data.update(
            {
                "title": "Weekly club",
                "time": {
                    "all_day": False,
                    "start": "2027-01-05T15:30",
                    "end": "2027-01-05T17:00",
                    "timezone": "Europe/Berlin",
                },
                "recurrence": {
                    "frequency": "weekly",
                    "interval": 1,
                    "weekdays": ["TU"],
                    "month_days": [],
                    "months": [],
                    "end": {"kind": "after_count", "count": 3},
                    "nonexistent_time": "skip",
                    "ambiguous_time": "earlier",
                    "short_month": "skip",
                    "leap_day": "leap_years_only",
                    "excluded_dates": [],
                    "additional_dates": [],
                },
            }
        )
        recurring = create_event_no_commit(
            session,
            identity=parent,
            data=EventWrite.model_validate(recurring_data),
        )
        override = update_with_scope_no_commit(
            session,
            event=recurring,
            identity=parent,
            changes=EventChanges(title="Special club"),
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key="2027-01-12T15:30",
        )
        assert override.series_parent_id == recurring.id
        january = read_authorized_range(
            session,
            identity=sam_user,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
        )["occurrences"]
        assert [item["title"] for item in january] == [
            "Weekly club",
            "Special club",
            "Weekly club",
        ]
        moved = find_event_occurrence(
            session,
            event=recurring,
            original_occurrence_key="2027-01-12T15:30",
        )
        assert moved.title == "Special club"
        impact = recurrence_impact(
            session,
            event=recurring,
            identity=parent,
            expected_version=2,
            edit_scope="following",
            original_occurrence_key="2027-01-12T15:30",
            changes=EventChanges(title="Later clubs"),
        )
        assert impact["affected_dates"] == ["2027-01-12", "2027-01-19"]
        assert impact["exception_count"] == 1
        assert impact["reminder_count"] >= 1
        updated_override = update_with_scope_no_commit(
            session,
            event=recurring,
            identity=parent,
            changes=EventChanges(title="Special club updated"),
            expected_version=2,
            edit_scope="occurrence",
            original_occurrence_key="2027-01-12T15:30",
        )
        assert updated_override.id == override.id
        assert recurring.version == 3
        assert [
            item["title"]
            for item in read_authorized_range(
                session,
                identity=sam_user,
                range_start=datetime(2027, 1, 1, tzinfo=UTC),
                range_end=datetime(2027, 2, 1, tzinfo=UTC),
            )["occurrences"]
        ] == ["Weekly club", "Special club updated", "Weekly club"]
        duplicated = duplicate_event_no_commit(
            session,
            event=recurring,
            identity=parent,
            expected_version=3,
            original_occurrence_key="2027-01-12T15:30",
            time={
                "all_day": False,
                "start": "2027-02-02T15:30",
                "end": "2027-02-02T17:00",
                "timezone": "Europe/Berlin",
            },
        )
        assert duplicated.title == "Special club updated"
        assert duplicated.recurrence_json is None
        assert duplicated.series_parent_id is None
        set_rsvp_no_commit(
            session,
            event=recurring,
            identity=sam_user,
            response="declined",
            private_comment="Only this week",
            expected_version=3,
            original_occurrence_key="2027-01-19T15:30",
        )
        occurrence_payload = pack_event(
            session,
            event=recurring,
            actor=sam_user,
            original_occurrence_key="2027-01-19T15:30",
        )
        assert occurrence_payload["participants"][0]["response"] == "declined"
        assert occurrence_payload["participants"][0]["response_comment"] == "Only this week"
        assert pack_event(session, event=recurring, actor=sam_user)["participants"][0][
            "response"
        ] == "needs_action"
        january_internal = fetch_household_occurrences(
            session,
            household_id=household.id,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
        )
        jan_19 = next(
            row
            for row in january_internal
            if row.event_id == recurring.id
            and row.original_occurrence_key == "2027-01-19T15:30"
        )
        assert jan_19.person_ids == ()
        assert jan_19.participant_ids == (sam_member.id,)

        request_hash = canonical_request_hash({"event_id": recurring.id, "value": 1})
        claim = claim_idempotency_key(
            session,
            household_id=household.id,
            actor_user_id=parent.id,
            action="test.core",
            operation_id="same-operation",
            request_hash=request_hash,
        )
        assert claim.replayed is False
        finish_idempotency_key(
            session,
            claim=claim,
            status_code=200,
            response_body={"result": {"event_id": recurring.id}},
        )
        replay = claim_idempotency_key(
            session,
            household_id=household.id,
            actor_user_id=parent.id,
            action="test.core",
            operation_id="same-operation",
            request_hash=request_hash,
        )
        assert replay.replayed is True
        assert replay.response == {"result": {"event_id": recurring.id}}
        try:
            claim_idempotency_key(
                session,
                household_id=household.id,
                actor_user_id=parent.id,
                action="test.core",
                operation_id="same-operation",
                request_hash=canonical_request_hash(
                    {"event_id": recurring.id, "value": 2}
                ),
            )
        except CalendarError as exc:
            assert exc.code == "operation_reused"
        else:
            raise AssertionError("Changed operation bodies must not replay")
        cancel_event_no_commit(
            session,
            event=recurring,
            identity=parent,
            expected_version=4,
            edit_scope="following",
            original_occurrence_key="2027-01-19T15:30",
        )
        assert [
            row.original_occurrence_key
            for row in fetch_household_occurrences(
                session,
                household_id=household.id,
                range_start=datetime(2027, 1, 1, tzinfo=UTC),
                range_end=datetime(2027, 2, 1, tzinfo=UTC),
            )
            if row.event_id == recurring.id
        ] == ["2027-01-05T15:30", "2027-01-12T15:30"]

        filtered = read_authorized_range(
            session,
            identity=sam_user,
            range_start=datetime(2026, 12, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
            person_ids=[sam_member.id],
            member_match="only",
            tags=["SCHOOL"],
            scopes=["selected"],
            limit=1,
        )
        assert len(filtered["occurrences"]) == 1
        assert filtered["next_cursor"] is not None
        second_page = read_authorized_range(
            session,
            identity=sam_user,
            range_start=datetime(2026, 12, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
            person_ids=[sam_member.id],
            member_match="only",
            tags=["school"],
            scopes=["selected"],
            cursor=filtered["next_cursor"],
            limit=1,
        )
        assert (
            second_page["occurrences"][0]["event_id"],
            second_page["occurrences"][0]["original_occurrence_key"],
        ) != (
            filtered["occurrences"][0]["event_id"],
            filtered["occurrences"][0]["original_occurrence_key"],
        )
        assert read_authorized_range(
            session,
            identity=sam_user,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
            layers=["chores"],
        ) == {"occurrences": [], "next_cursor": None}

        resource = create_resource_no_commit(
            session,
            identity=parent,
            payload=CreateResourceRequest(
                operation_id="resource-create",
                name="Family car",
                kind="vehicle",
                color="#123456",
            ),
        )
        assert pack_resource(resource, can_manage=True)["allowed_actions"] == [
            "view",
            "manage",
        ]
        try:
            list_resources(session, identity=sam_user)
        except CalendarError as exc:
            assert exc.code == "forbidden"
            assert exc.status_code == 403
        else:
            raise AssertionError("A child must not list household resources")
        transport_data = write.model_dump(mode="json")
        transport_data.update(
            {
                "title": "Morning appointment",
                "participants": [
                    {"member_id": sam_member.id, "role": "required"},
                    {"member_id": parent_member.id, "role": "driver"},
                ],
                "time": {
                    "all_day": False,
                    "start": "2027-02-10T10:00",
                    "end": "2027-02-10T11:00",
                    "timezone": "Europe/Berlin",
                },
                "transport_legs": [
                    {
                        "driver_member_id": parent_member.id,
                        "kind": "dropoff",
                        "start": "2027-02-10T09:30",
                        "end": "2027-02-10T10:00",
                        "timezone": "Europe/Berlin",
                        "resource_ids": [resource.id],
                    }
                ],
            }
        )
        transport_event = create_event_no_commit(
            session,
            identity=parent,
            data=EventWrite.model_validate(transport_data),
        )
        session.flush()
        parent_busy = fetch_internal_occurrences(
            session,
            parent,
            start_utc=datetime(2027, 2, 10, 8, tzinfo=UTC),
            end_utc=datetime(2027, 2, 10, 11, tzinfo=UTC),
            member_ids=[parent_member.id],
            resource_ids=[],
        )
        assert [row.event_id for row in parent_busy.items] == [transport_event.id]
        assert ":transport:" in parent_busy.items[0].original_occurrence_key
        assert parent_busy.items[0].start_utc == datetime(2027, 2, 10, 8, 30, tzinfo=UTC)
        assert parent_busy.items[0].end_utc == datetime(2027, 2, 10, 9, tzinfo=UTC)
        update_resource_no_commit(
            session,
            identity=parent,
            resource_id=resource.id,
            payload=UpdateResourceRequest(
                operation_id="resource-update",
                expected_version=1,
                name="School car",
            ),
        )
        assert resource.name == "School car" and resource.version == 2
        try:
            delete_resource_no_commit(
                session,
                identity=parent,
                resource_id=resource.id,
                expected_version=2,
            )
        except CalendarError as exc:
            assert exc.code == "resource_in_use"
        else:
            raise AssertionError("A resource used by a future transport leg must stay active")
        assert resource.active is True and resource.version == 2
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=False,
        )
        assert not list(
            session.scalars(
                select(CalendarReminderTrigger.id).where(
                    CalendarReminderTrigger.household_id == household.id,
                    CalendarReminderTrigger.state.in_(("scheduled", "processing")),
                )
            )
        )
        session.commit()


def test_driver_preview_token_matches_core_save_recheck(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-driver-token.db'}")
    monkeypatch.setenv("SECRET_KEY", "s" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Home", timezone="Europe/Berlin")
        parent = session.get(User, household.owner_user_id)
        assert parent is not None
        child = Child(household_id=household.id, name="Sam", active=True)
        session.add(child)
        session.flush()
        child_user = User(
            household_id=household.id,
            email="sam-driver@example.test",
            password_hash="not-used",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        session.add(child_user)
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        sync_household_members(session, household_id=household.id)
        parent_member = actor_member(session, parent)
        child_member = actor_member(session, child_user)
        session.commit()
        legacy_availability = calculate_availability(
            session,
            parent,
            AvailabilityRequest(
                required_member_ids=[child_member.id],
                driver_member_ids=[parent_member.id],
                duration_minutes=60,
                window_start=date(2027, 2, 10),
                window_end=date(2027, 2, 11),
                timezone="Europe/Berlin",
                earliest_local_time=time(10),
                latest_local_time=time(11),
            ),
        )
        event_payload = {
            "title": "Morning appointment",
            "scope": "selected",
            "time": {
                "all_day": False,
                "start": "2027-02-10T10:00",
                "end": "2027-02-10T11:00",
                "timezone": "Europe/Berlin",
            },
            "organizer_member_id": parent_member.id,
            "viewer_member_ids": [child_member.id],
            "participants": [{"member_id": child_member.id, "role": "required"}],
            "transport_legs": [
                {
                    "driver_member_id": parent_member.id,
                    "kind": "dropoff",
                    "start": "2027-02-10T09:30",
                    "end": "2027-02-10T10:00",
                    "timezone": "Europe/Berlin",
                    "resource_ids": [],
                }
            ],
        }
        with pytest.raises(CalendarError) as generic_rejected:
            create_event_no_commit(
                session,
                identity=parent,
                conflict_acknowledgement_token=str(
                    legacy_availability["conflict_acknowledgement_token"]
                ),
                data=EventWrite.model_validate(event_payload),
            )
        assert generic_rejected.value.code == "conflict_changed"
        session.rollback()
        assert session.scalar(
            select(CalendarEvent.id).where(
                CalendarEvent.title == "Morning appointment"
            )
        ) is None

        exact_request = AvailabilityRequest(
            required_member_ids=[child_member.id],
            driver_member_ids=[parent_member.id],
            duration_minutes=60,
            window_start=date(2027, 2, 10),
            window_end=date(2027, 2, 11),
            timezone="Europe/Berlin",
            earliest_local_time=time(10),
            latest_local_time=time(11),
            proposed_candidate={
                "time": event_payload["time"],
                "transport_legs": event_payload["transport_legs"],
                "resource_reservations": [],
            },
        )
        exact_preview = calculate_availability(session, parent, exact_request)
        event = create_event_no_commit(
            session,
            identity=parent,
            conflict_acknowledgement_token=str(
                exact_preview["conflict_acknowledgement_token"]
            ),
            data=EventWrite.model_validate(event_payload),
        )
        assert event.version == 1
        session.commit()

        changed_payload = dict(event_payload)
        changed_payload["title"] = "Changed transport appointment"
        changed_payload["transport_legs"] = [
            {
                **event_payload["transport_legs"][0],
                "start": "2027-02-10T09:15",
            }
        ]
        with pytest.raises(CalendarError) as changed_rejected:
            create_event_no_commit(
                session,
                identity=parent,
                conflict_acknowledgement_token=str(
                    exact_preview["conflict_acknowledgement_token"]
                ),
                data=EventWrite.model_validate(changed_payload),
            )
        assert changed_rejected.value.code == "conflict_changed"
        session.rollback()
        assert session.scalar(
            select(CalendarEvent.id).where(
                CalendarEvent.title == "Changed transport appointment"
            )
        ) is None
