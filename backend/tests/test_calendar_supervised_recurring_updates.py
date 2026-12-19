from __future__ import annotations

import json

import pytest
from sqlalchemy import func, select

from app.models import User, UserModuleAccess
from app.models.calendar import CalendarEvent
from app.models.enums import UserRole
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.access import CalendarError, actor_member, pack_event
from app.services.calendar.event_persistence import create_event_no_commit
from app.services.calendar.events import update_with_scope_no_commit
from household_fixtures import household_with_owner
from test_calendar_privacy import _event_write, privacy_db


PRIVATE_FIELDS = {
    "private_notes",
    "directions_url",
    "meeting_url",
    "reminder_rules",
}
RECURRENCE = {
    "frequency": "weekly",
    "interval": 1,
    "weekdays": ["SU"],
    "month_days": [],
    "months": [],
    "end": {"kind": "after_count", "count": 5},
    "nonexistent_time": "skip",
    "ambiguous_time": "earlier",
    "short_month": "skip",
    "leap_day": "leap_years_only",
    "excluded_dates": [],
    "additional_dates": [],
}


def _create_child_recurring_event(session, ids):
    child = session.get(User, ids["child_user"])
    assert child is not None
    child_member = actor_member(session, child)
    data = _event_write(child_member.id, child_member.id).model_dump(mode="json")
    data["recurrence"] = RECURRENCE
    event = create_event_no_commit(
        session,
        actor=child,
        data=EventWrite.model_validate(data),
        record_alerts=False,
    )
    session.flush()
    return child, child_member, event


def _private_values(event: CalendarEvent) -> tuple[object, ...]:
    return (
        event.private_notes,
        event.directions_url,
        event.meeting_url,
        json.loads(event.reminder_rules_json),
    )


def _assert_private_readback(session, *, event, child, supervisor) -> None:
    child_payload = pack_event(session, event=event, actor=child)
    assert child_payload["private_notes"] == "Avery's private draft note"
    assert child_payload["directions_url"] == "https://maps.example.test/private-route"
    assert child_payload["meeting_url"] == "https://meet.example.test/private-room"
    assert child_payload["reminder_rules"]
    supervisor_payload = pack_event(session, event=event, actor=supervisor)
    assert PRIVATE_FIELDS.isdisjoint(supervisor_payload)


@pytest.mark.parametrize("parent_key", ["owner", "other_parent"])
def test_parent_roles_can_create_and_repeat_supervised_occurrence_override(
    privacy_db,
    parent_key: str,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids[parent_key])
        assert parent is not None
        if parent_key == "owner":
            parent.role = UserRole.PARENT_ADMIN
        child, child_member, root = _create_child_recurring_event(session, ids)
        original_private = _private_values(root)

        override = update_with_scope_no_commit(
            session,
            event=root,
            identity=parent,
            changes=EventChanges(title="Supervised swim"),
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key="2026-12-27T10:00",
        )
        repeated = update_with_scope_no_commit(
            session,
            event=root,
            identity=parent,
            changes=EventChanges(title="Supervised swim updated"),
            expected_version=2,
            edit_scope="occurrence",
            original_occurrence_key="2026-12-27T10:00",
        )

        assert repeated.id == override.id
        assert root.version == 3
        assert repeated.version == 2
        assert repeated.title == "Supervised swim updated"
        for stored in (root, repeated):
            assert stored.created_by_member_id == child_member.id
            assert stored.organizer_member_id == child_member.id
            assert _private_values(stored) == original_private
            _assert_private_readback(
                session, event=stored, child=child, supervisor=parent
            )


@pytest.mark.parametrize("parent_key", ["owner", "other_parent"])
def test_parent_roles_can_split_supervised_following_occurrences(
    privacy_db,
    parent_key: str,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids[parent_key])
        assert parent is not None
        if parent_key == "owner":
            parent.role = UserRole.PARENT_ADMIN
        child, child_member, root = _create_child_recurring_event(session, ids)
        original_private = _private_values(root)

        successor = update_with_scope_no_commit(
            session,
            event=root,
            identity=parent,
            changes=EventChanges(title="Later supervised swims"),
            expected_version=1,
            edit_scope="following",
            original_occurrence_key="2026-12-27T10:00",
        )

        assert root.version == 2
        assert successor.series_parent_id == root.id
        assert successor.title == "Later supervised swims"
        for stored in (root, successor):
            assert stored.created_by_member_id == child_member.id
            assert stored.organizer_member_id == child_member.id
            assert _private_values(stored) == original_private
            _assert_private_readback(
                session, event=stored, child=child, supervisor=parent
            )


def test_child_creator_can_edit_own_recurring_personal_occurrence(privacy_db) -> None:
    factory, ids = privacy_db
    with factory() as session:
        child, child_member, root = _create_child_recurring_event(session, ids)

        override = update_with_scope_no_commit(
            session,
            event=root,
            identity=child,
            changes=EventChanges(private_notes="Creator-updated note"),
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key="2026-12-27T10:00",
        )

        assert root.private_notes == "Avery's private draft note"
        assert override.private_notes == "Creator-updated note"
        assert override.created_by_member_id == child_member.id
        assert override.organizer_member_id == child_member.id
        assert pack_event(session, event=override, actor=child)["private_notes"] == (
            "Creator-updated note"
        )


def test_parent_approval_can_detach_following_child_series_as_family(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        assert parent is not None
        child, child_member, root = _create_child_recurring_event(session, ids)
        original_private = _private_values(root)

        successor = update_with_scope_no_commit(
            session,
            event=root,
            identity=parent,
            changes=EventChanges.model_validate(
                {
                    "title": "Published swim",
                    "scope": "family",
                    "screen_publication": {"mode": "title"},
                }
            ),
            expected_version=1,
            edit_scope="following",
            original_occurrence_key="2026-12-27T10:00",
        )

        assert root.scope == "personal"
        assert successor.scope == "family"
        assert successor.screen_mode == "title"
        assert successor.created_by_member_id == child_member.id
        assert successor.organizer_member_id == child_member.id
        assert _private_values(successor) == original_private
        _assert_private_readback(
            session, event=successor, child=child, supervisor=parent
        )


@pytest.mark.parametrize("edit_scope", ["occurrence", "following"])
@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("private_notes", None),
        ("private_notes", "Parent replacement"),
        ("directions_url", None),
        ("directions_url", "https://maps.example.test/takeover"),
        ("meeting_url", None),
        ("meeting_url", "https://meet.example.test/takeover"),
        ("reminder_rules", []),
        (
            "reminder_rules",
            [{"kind": "offset", "amount": 5, "unit": "minutes", "channels": ["in_app"]}],
        ),
    ],
)
def test_supervising_parent_cannot_patch_recurring_creator_fields(
    privacy_db,
    edit_scope: str,
    field: str,
    value,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        assert parent is not None
        _, child_member, root = _create_child_recurring_event(session, ids)
        root_id = root.id
        before = (
            root.version,
            root.recurrence_json,
            root.created_by_member_id,
            root.organizer_member_id,
            _private_values(root),
        )
        session.commit()
        count_before = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises(CalendarError) as denied:
            update_with_scope_no_commit(
                session,
                event=root,
                identity=parent,
                changes=EventChanges.model_validate({field: value}),
                expected_version=1,
                edit_scope=edit_scope,
                original_occurrence_key="2026-12-27T10:00",
            )

        assert (denied.value.code, denied.value.status_code) == ("forbidden", 403)
        stored = session.get(CalendarEvent, root_id)
        assert stored is not None
        assert (
            stored.version,
            stored.recurrence_json,
            stored.created_by_member_id,
            stored.organizer_member_id,
            _private_values(stored),
        ) == before
        assert stored.created_by_member_id == child_member.id
        assert session.scalar(select(func.count(CalendarEvent.id))) == count_before


@pytest.mark.parametrize("edit_scope", ["occurrence", "following"])
@pytest.mark.parametrize("organizer_value", [None, "parent"])
def test_supervising_parent_cannot_take_over_recurring_organizer(
    privacy_db,
    edit_scope: str,
    organizer_value: str | None,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        assert parent is not None
        parent_member = actor_member(session, parent)
        _, child_member, root = _create_child_recurring_event(session, ids)
        session.commit()
        count_before = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises(CalendarError) as denied:
            update_with_scope_no_commit(
                session,
                event=root,
                identity=parent,
                changes=EventChanges.model_validate(
                    {
                        "organizer_member_id": (
                            parent_member.id
                            if organizer_value == "parent"
                            else None
                        )
                    }
                ),
                expected_version=1,
                edit_scope=edit_scope,
                original_occurrence_key="2026-12-27T10:00",
            )

        assert (denied.value.code, denied.value.status_code) == ("forbidden", 403)
        stored = session.get(CalendarEvent, root.id)
        assert stored is not None
        assert stored.version == 1
        assert stored.created_by_member_id == child_member.id
        assert stored.organizer_member_id == child_member.id
        assert session.scalar(select(func.count(CalendarEvent.id))) == count_before


@pytest.mark.parametrize("person_kind", ["same_household", "other_household"])
@pytest.mark.parametrize("edit_scope", ["series", "following"])
def test_supervising_parent_cannot_add_invalid_person_without_state_change(
    privacy_db,
    person_kind: str,
    edit_scope: str,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        sibling = session.get(User, ids["sibling_user"])
        assert parent is not None and sibling is not None
        _, child_member, root = _create_child_recurring_event(session, ids)
        if person_kind == "same_household":
            invalid_member_id = actor_member(session, sibling).id
        else:
            unrelated = household_with_owner(
                session,
                name="Unrelated recurring home",
                timezone="Europe/Berlin",
            )
            unrelated_parent = session.get(User, unrelated.owner_user_id)
            assert unrelated_parent is not None
            invalid_member_id = actor_member(session, unrelated_parent).id
        session.commit()
        count_before = session.scalar(select(func.count(CalendarEvent.id)))

        with pytest.raises(CalendarError) as denied:
            update_with_scope_no_commit(
                session,
                event=root,
                identity=parent,
                changes=EventChanges.model_validate(
                    {
                        "participants": [
                            {"member_id": child_member.id, "role": "required"},
                            {"member_id": invalid_member_id, "role": "optional"},
                        ]
                    }
                ),
                expected_version=1,
                edit_scope=edit_scope,
                original_occurrence_key="2026-12-27T10:00",
            )

        expected = (
            ("forbidden", 403)
            if person_kind == "same_household"
            else ("not_found", 404)
        )
        assert (denied.value.code, denied.value.status_code) == expected
        assert root.version == 1
        assert root.organizer_member_id == child_member.id
        assert session.scalar(select(func.count(CalendarEvent.id))) == count_before


def test_read_only_and_wrong_household_cannot_clone_supervised_recurrence(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        read_only_parent = session.get(User, ids["other_parent"])
        assert read_only_parent is not None
        session.add(
            UserModuleAccess(
                user_id=read_only_parent.id,
                module_key="calendar",
                can_view=True,
                can_manage=False,
            )
        )
        _, child_member, root = _create_child_recurring_event(session, ids)
        unrelated = household_with_owner(
            session,
            name="Wrong household recurring home",
            timezone="Europe/Berlin",
        )
        unrelated_parent = session.get(User, unrelated.owner_user_id)
        assert unrelated_parent is not None
        session.commit()
        count_before = session.scalar(select(func.count(CalendarEvent.id)))

        for actor, expected in (
            (read_only_parent, ("forbidden", 403)),
            (unrelated_parent, ("not_found", 404)),
        ):
            with pytest.raises(CalendarError) as denied:
                update_with_scope_no_commit(
                    session,
                    event=root,
                    identity=actor,
                    changes=EventChanges(title="Unauthorized recurring change"),
                    expected_version=1,
                    edit_scope="following",
                    original_occurrence_key="2026-12-27T10:00",
                )
            assert (denied.value.code, denied.value.status_code) == expected
            assert root.version == 1
            assert root.created_by_member_id == child_member.id
            assert root.organizer_member_id == child_member.id
            assert session.scalar(select(func.count(CalendarEvent.id))) == count_before
