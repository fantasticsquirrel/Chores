from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import Child, User
from app.models.calendar import (
    CalendarEvent,
    CalendarEventSourceLink,
    CalendarRecurrenceException,
)
from app.models.enums import UserRole
from app.services.calendar.access import CalendarError, actor_member, sync_household_members
from app.services.calendar.read import fetch_household_occurrences
from app.services.calendar.scoped_trash import (
    delete_scoped_no_commit,
    restore_record_no_commit,
    scoped_record_for_event,
)
from app.services.calendar.scoped_trash_listing import trash_page
from app.services.calendar.writing import delete_event_no_commit
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def scoped_trash_db(tmp_path, monkeypatch):
    database_url = f"sqlite:///{tmp_path / 'calendar-scoped-trash.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("SECRET_KEY", "t" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(database_url)
    with factory() as session:
        household = household_with_owner(session, name="Trash home", timezone="UTC")
        owner = session.get(User, household.owner_user_id)
        # Anchor membership before the fixed Dec 22 series.
        owner.created_at = datetime(2026, 12, 1, 12, tzinfo=UTC)
        service = ModuleService()
        service.ensure_catalog(session)
        service.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        sync_household_members(session, household_id=household.id)
        member = actor_member(session, owner)
        event = CalendarEvent(
            household_id=household.id,
            created_by_member_id=member.id,
            organizer_member_id=member.id,
            scope="family",
            title="Three day series",
            tags_json="[]",
            status="tentative",
            busy_mode="tentative",
            all_day=False,
            start_local="2026-12-22T09:00",
            end_local="2026-12-22T10:00",
            timezone="UTC",
            start_utc=datetime(2026, 12, 22, 9, tzinfo=UTC),
            end_utc=datetime(2026, 12, 22, 10, tzinfo=UTC),
            recurrence_json=json.dumps(
                {
                    "frequency": "daily",
                    "end": {"kind": "after_count", "count": 3},
                }
            ),
            reminder_rules_json="[]",
            screen_mode="hidden",
        )
        session.add(event)
        session.commit()
        yield factory, household.id, owner.id, event.id


def _keys(session, household_id: int) -> list[str]:
    rows = fetch_household_occurrences(
        session,
        household_id=household_id,
        range_start=datetime(2026, 12, 21, tzinfo=UTC),
        range_end=datetime(2026, 12, 27, tzinfo=UTC),
    )
    return [row.original_occurrence_key for row in rows]


@pytest.mark.parametrize(
    ("scope", "key", "after_delete"),
    [
        ("occurrence", "2026-12-22T09:00", ["2026-12-23T09:00", "2026-12-24T09:00"]),
        ("occurrence", "2026-12-23T09:00", ["2026-12-22T09:00", "2026-12-24T09:00"]),
        ("occurrence", "2026-12-24T09:00", ["2026-12-22T09:00", "2026-12-23T09:00"]),
        ("following", "2026-12-22T09:00", []),
        ("following", "2026-12-23T09:00", ["2026-12-22T09:00"]),
        ("following", "2026-12-24T09:00", ["2026-12-22T09:00", "2026-12-23T09:00"]),
    ],
)
def test_scoped_trash_survives_fresh_session_and_restores_exactly_once(
    scoped_trash_db, scope: str, key: str, after_delete: list[str]
) -> None:
    factory, household_id, owner_id, event_id = scoped_trash_db
    with factory() as session:
        owner = session.get(User, owner_id)
        event = session.get(CalendarEvent, event_id)
        deleted = delete_scoped_no_commit(
            session,
            event=event,
            identity=owner,
            expected_version=1,
            edit_scope=scope,
            original_occurrence_key=key,
        )
        tombstone_id = deleted.event.id
        tombstone_version = deleted.event.version
        session.commit()

    with factory() as session:
        owner = session.get(User, owner_id)
        assert _keys(session, household_id) == after_delete
        page = trash_page(session, identity=owner, cursor=None, limit=10)
        assert [(row["event_id"], row["edit_scope"]) for row in page["items"]] == [
            (tombstone_id, scope)
        ]
        tombstone = session.get(CalendarEvent, tombstone_id)
        assert tombstone.status == "tentative"
        record = scoped_record_for_event(session, event=tombstone)
        restored = restore_record_no_commit(
            session,
            record=record,
            identity=owner,
            expected_version=tombstone_version,
            edit_scope=scope,
            original_occurrence_key=key,
            conflict_acknowledgement_token=None,
        )
        assert restored.version == tombstone_version + 1
        session.commit()

    with factory() as session:
        assert _keys(session, household_id) == [
            "2026-12-22T09:00",
            "2026-12-23T09:00",
            "2026-12-24T09:00",
        ]
        tombstone = session.get(CalendarEvent, tombstone_id)
        assert tombstone.status == "tentative"
        restored_version = tombstone.version
        owner = session.get(User, owner_id)
        with pytest.raises(CalendarError) as repeated:
            restore_record_no_commit(
                session,
                record=scoped_record_for_event(session, event=tombstone),
                identity=owner,
                expected_version=restored_version,
                edit_scope=scope,
                original_occurrence_key=key,
                conflict_acknowledgement_token=None,
            )
        assert (repeated.value.code, repeated.value.status_code) == ("not_found", 404)
        assert tombstone.version == restored_version


def test_scoped_trash_fails_closed_for_invalid_stale_wrong_and_expired_requests(
    scoped_trash_db,
) -> None:
    factory, _, owner_id, event_id = scoped_trash_db
    with factory() as session:
        owner = session.get(User, owner_id)
        event = session.get(CalendarEvent, event_id)
        with pytest.raises(CalendarError) as invalid:
            delete_scoped_no_commit(
                session,
                event=event,
                identity=owner,
                expected_version=1,
                edit_scope="occurrence",
                original_occurrence_key="2026-12-25T09:00",
            )
        assert (invalid.value.code, invalid.value.status_code) == ("not_found", 404)
        session.rollback()
        assert session.get(CalendarEvent, event_id).version == 1
        assert not list(session.scalars(select(CalendarRecurrenceException)))

        event = session.get(CalendarEvent, event_id)
        deleted = delete_scoped_no_commit(
            session,
            event=event,
            identity=owner,
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key="2026-12-23T09:00",
        )
        tombstone_id = deleted.event.id
        session.commit()

    with factory() as session:
        owner = session.get(User, owner_id)
        tombstone = session.get(CalendarEvent, tombstone_id)
        record = scoped_record_for_event(session, event=tombstone)
        with pytest.raises(CalendarError) as wrong_scope:
            restore_record_no_commit(
                session,
                record=record,
                identity=owner,
                expected_version=tombstone.version,
                edit_scope="following",
                original_occurrence_key="2026-12-23T09:00",
                conflict_acknowledgement_token=None,
            )
        assert (wrong_scope.value.code, wrong_scope.value.status_code) == (
            "validation_error",
            422,
        )
        session.rollback()

        tombstone = session.get(CalendarEvent, tombstone_id)
        record = scoped_record_for_event(session, event=tombstone)
        with pytest.raises(CalendarError) as stale:
            restore_record_no_commit(
                session,
                record=record,
                identity=owner,
                expected_version=tombstone.version + 1,
                edit_scope="occurrence",
                original_occurrence_key="2026-12-23T09:00",
                conflict_acknowledgement_token=None,
            )
        assert (stale.value.code, stale.value.status_code) == ("stale_version", 409)
        session.rollback()

        tombstone = session.get(CalendarEvent, tombstone_id)
        tombstone.recoverable_until = datetime.now(UTC) - timedelta(seconds=1)
        session.commit()

    with factory() as session:
        owner = session.get(User, owner_id)
        assert trash_page(session, identity=owner, cursor=None, limit=10)["items"] == []
        tombstone = session.get(CalendarEvent, tombstone_id)
        record = scoped_record_for_event(session, event=tombstone)
        with pytest.raises(CalendarError) as expired:
            restore_record_no_commit(
                session,
                record=record,
                identity=owner,
                expected_version=tombstone.version,
                edit_scope="occurrence",
                original_occurrence_key="2026-12-23T09:00",
                conflict_acknowledgement_token=None,
            )
        assert (expired.value.code, expired.value.status_code) == ("not_found", 404)


def test_occurrence_delete_reuses_moved_override_identity_and_private_state(
    scoped_trash_db,
) -> None:
    factory, household_id, owner_id, event_id = scoped_trash_db
    key = "2026-12-23T09:00"
    with factory() as session:
        root = session.get(CalendarEvent, event_id)
        override = CalendarEvent(
            household_id=household_id,
            created_by_member_id=root.created_by_member_id,
            organizer_member_id=root.organizer_member_id,
            scope="family",
            title="Moved occurrence",
            private_notes="retain this private state",
            tags_json="[]",
            status="tentative",
            busy_mode="tentative",
            all_day=False,
            start_local="2026-12-23T14:00",
            end_local="2026-12-23T15:00",
            timezone="UTC",
            start_utc=datetime(2026, 12, 23, 14, tzinfo=UTC),
            end_utc=datetime(2026, 12, 23, 15, tzinfo=UTC),
            reminder_rules_json="[]",
            screen_mode="hidden",
            series_parent_id=root.id,
            version=4,
        )
        session.add(override)
        session.flush()
        session.add(
            CalendarRecurrenceException(
                event_id=root.id,
                household_id=household_id,
                original_occurrence_key=key,
                action="override",
                override_event_id=override.id,
            )
        )
        session.commit()
        override_id = override.id

    with factory() as session:
        owner = session.get(User, owner_id)
        root = session.get(CalendarEvent, event_id)
        record = delete_scoped_no_commit(
            session,
            event=root,
            identity=owner,
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key=key,
        )
        assert record.event.id == override_id
        assert record.event.version == 5
        session.commit()

    with factory() as session:
        owner = session.get(User, owner_id)
        override = session.get(CalendarEvent, override_id)
        record = scoped_record_for_event(session, event=override)
        restored = restore_record_no_commit(
            session,
            record=record,
            identity=owner,
            expected_version=5,
            edit_scope="occurrence",
            original_occurrence_key=key,
            conflict_acknowledgement_token=None,
        )
        assert restored.id == override_id
        assert restored.version == 6
        assert restored.private_notes == "retain this private state"
        assert restored.status == "tentative"
        session.commit()

    with factory() as session:
        root_marker = session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == event_id,
                CalendarRecurrenceException.original_occurrence_key == key,
            )
        )
        assert root_marker.action == "override"
        assert root_marker.override_event_id == override_id
        rows = fetch_household_occurrences(
            session,
            household_id=household_id,
            range_start=datetime(2026, 12, 21, tzinfo=UTC),
            range_end=datetime(2026, 12, 27, tzinfo=UTC),
        )
        moved = next(row for row in rows if row.original_occurrence_key == key)
        assert moved.effective_event_id == override_id
        assert moved.start_utc == datetime(2026, 12, 23, 14, tzinfo=UTC)


def test_trash_pagination_is_bounded_and_cursor_is_validated(scoped_trash_db) -> None:
    factory, household_id, owner_id, event_id = scoped_trash_db
    with factory() as session:
        owner = session.get(User, owner_id)
        root = session.get(CalendarEvent, event_id)
        delete_scoped_no_commit(
            session,
            event=root,
            identity=owner,
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key="2026-12-23T09:00",
        )
        member = actor_member(session, owner)
        single = CalendarEvent(
            household_id=household_id,
            created_by_member_id=member.id,
            organizer_member_id=member.id,
            scope="family",
            title="Second trash item",
            tags_json="[]",
            status="confirmed",
            busy_mode="free",
            all_day=False,
            start_local="2026-12-26T09:00",
            end_local="2026-12-26T10:00",
            timezone="UTC",
            start_utc=datetime(2026, 12, 26, 9, tzinfo=UTC),
            end_utc=datetime(2026, 12, 26, 10, tzinfo=UTC),
            reminder_rules_json="[]",
            screen_mode="hidden",
        )
        session.add(single)
        session.flush()
        delete_event_no_commit(
            session, event=single, identity=owner, expected_version=1
        )
        session.commit()

    with factory() as session:
        owner = session.get(User, owner_id)
        first = trash_page(session, identity=owner, cursor=None, limit=1)
        assert len(first["items"]) == 1
        assert first["next_cursor"] is not None
        second = trash_page(
            session, identity=owner, cursor=first["next_cursor"], limit=1
        )
        assert len(second["items"]) == 1
        assert second["next_cursor"] is None
        assert first["items"][0]["event_id"] != second["items"][0]["event_id"]
        with pytest.raises(CalendarError) as malformed:
            trash_page(session, identity=owner, cursor="not-a-cursor", limit=1)
        assert (malformed.value.code, malformed.value.status_code) == (
            "validation_error",
            422,
        )


def test_revoked_source_access_hides_trash_and_blocks_restore(scoped_trash_db) -> None:
    factory, _, owner_id, event_id = scoped_trash_db
    key = "2026-12-23T09:00"
    with factory() as session:
        owner = session.get(User, owner_id)
        root = session.get(CalendarEvent, event_id)
        deleted = delete_scoped_no_commit(
            session,
            event=root,
            identity=owner,
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key=key,
        )
        tombstone_id = deleted.event.id
        session.add(
            CalendarEventSourceLink(
                event_id=tombstone_id,
                household_id=root.household_id,
                kind="recipe",
                source_id="revoked-or-missing-source",
            )
        )
        session.commit()

    with factory() as session:
        owner = session.get(User, owner_id)
        assert trash_page(session, identity=owner, cursor=None, limit=10)["items"] == []
        tombstone = session.get(CalendarEvent, tombstone_id)
        record = scoped_record_for_event(session, event=tombstone)
        with pytest.raises(CalendarError) as denied:
            restore_record_no_commit(
                session,
                record=record,
                identity=owner,
                expected_version=tombstone.version,
                edit_scope="occurrence",
                original_occurrence_key=key,
                conflict_acknowledgement_token=None,
            )
        assert denied.value.status_code in {403, 404}


def test_trash_hides_other_parent_private_and_cross_household_but_allows_child_supervision(
    scoped_trash_db,
) -> None:
    factory, household_id, owner_id, _ = scoped_trash_db
    now = datetime.now(UTC)
    with factory() as session:
        owner = session.get(User, owner_id)
        other_parent = User(
            household_id=household_id,
            email="other-trash-parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        child = Child(household_id=household_id, name="Trash child", active=True)
        session.add_all((other_parent, child))
        session.flush()
        child_user = User(
            household_id=household_id,
            email="trash-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child.id,
        )
        session.add(child_user)
        session.flush()
        sync_household_members(session, household_id=household_id)
        other_member = actor_member(session, other_parent)
        child_member = actor_member(session, child_user)

        def deleted_personal(member_id: str, title: str) -> CalendarEvent:
            return CalendarEvent(
                household_id=household_id,
                created_by_member_id=member_id,
                organizer_member_id=member_id,
                scope="personal",
                title=title,
                tags_json="[]",
                status="deleted",
                busy_mode="busy",
                all_day=False,
                start_local="2026-12-27T09:00",
                end_local="2026-12-27T10:00",
                timezone="UTC",
                start_utc=datetime(2026, 12, 27, 9, tzinfo=UTC),
                end_utc=datetime(2026, 12, 27, 10, tzinfo=UTC),
                reminder_rules_json="[]",
                screen_mode="hidden",
                deleted_at=now,
                recoverable_until=now + timedelta(days=30),
                version=2,
            )

        private_parent = deleted_personal(other_member.id, "Other parent private")
        child_personal = deleted_personal(child_member.id, "Child supervised item")
        session.add_all((private_parent, child_personal))

        unrelated = household_with_owner(
            session, name="Unrelated trash home", timezone="UTC"
        )
        ModuleService().set_household_access(
            session,
            household_id=unrelated.id,
            module_key="calendar",
            enabled=True,
        )
        sync_household_members(session, household_id=unrelated.id)
        unrelated_owner = session.get(User, unrelated.owner_user_id)
        unrelated_member = actor_member(session, unrelated_owner)
        cross_household = CalendarEvent(
            household_id=unrelated.id,
            created_by_member_id=unrelated_member.id,
            organizer_member_id=unrelated_member.id,
            scope="family",
            title="Cross household secret",
            tags_json="[]",
            status="deleted",
            busy_mode="busy",
            all_day=False,
            start_local="2026-12-27T09:00",
            end_local="2026-12-27T10:00",
            timezone="UTC",
            start_utc=datetime(2026, 12, 27, 9, tzinfo=UTC),
            end_utc=datetime(2026, 12, 27, 10, tzinfo=UTC),
            reminder_rules_json="[]",
            screen_mode="hidden",
            deleted_at=now,
            recoverable_until=now + timedelta(days=30),
            version=2,
        )
        session.add(cross_household)
        session.commit()
        private_id = private_parent.id
        child_id = child_personal.id
        cross_id = cross_household.id

    with factory() as session:
        owner = session.get(User, owner_id)
        page = trash_page(session, identity=owner, cursor=None, limit=20)
        ids = {item["event_id"] for item in page["items"]}
        assert child_id in ids
        assert private_id not in ids
        assert cross_id not in ids
        assert "Other parent private" not in str(page)
        assert "Cross household secret" not in str(page)
