from __future__ import annotations

import json

import pytest
from sqlalchemy import select

from app.models import Child, User, UserModuleAccess
from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
)
from app.models.enums import UserRole
from app.schemas.calendar import EventChanges
from app.services.calendar.access import CalendarError, actor_member, pack_event
from app.services.calendar.event_persistence import (
    create_event_no_commit,
    update_event_no_commit,
)
from app.services.calendar.members import sync_household_members
from household_fixtures import household_with_owner
from test_calendar_privacy import _event_write, privacy_db


def _create_child_event(session, ids):
    child = session.get(User, ids["child_user"])
    assert child is not None
    child_member = actor_member(session, child)
    event = create_event_no_commit(
        session,
        actor=child,
        data=_event_write(child_member.id, child_member.id),
        record_alerts=False,
    )
    session.flush()
    return child_member, event


@pytest.mark.parametrize("parent_key", ["owner", "other_parent"])
def test_managing_parent_can_update_child_personal_event_without_private_access(
    privacy_db,
    parent_key: str,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids[parent_key])
        owner = session.get(User, ids["owner"])
        assert parent is not None and owner is not None
        owner.role = UserRole.PARENT_ADMIN
        child_member, event = _create_child_event(session, ids)
        related_before = (
            list(
                session.execute(
                    select(
                        CalendarEventGrant.member_id,
                        CalendarEventGrant.permission,
                    ).where(CalendarEventGrant.event_id == event.id)
                )
            ),
            list(
                session.execute(
                    select(
                        CalendarEventParticipant.member_id,
                        CalendarEventParticipant.role,
                        CalendarEventParticipant.response,
                    ).where(CalendarEventParticipant.event_id == event.id)
                )
            ),
        )
        event_id = event.id
        creator_id = event.created_by_member_id
        organizer_id = event.organizer_member_id
        private_values = (
            event.private_notes,
            event.directions_url,
            event.meeting_url,
            json.loads(event.reminder_rules_json),
        )

        updated = update_event_no_commit(
            session,
            event=event,
            actor=parent,
            data=EventChanges(title="Supervised appointment"),
            expected_version=1,
            record_alerts=False,
        )
        session.flush()

        assert updated.id == event_id
        assert updated.version == 2
        assert updated.created_by_member_id == creator_id
        assert updated.organizer_member_id == organizer_id
        assert updated.title == "Supervised appointment"
        assert (
            updated.private_notes,
            updated.directions_url,
            updated.meeting_url,
            json.loads(updated.reminder_rules_json),
        ) == private_values
        parent_payload = pack_event(session, event=updated, actor=parent)
        assert parent_payload["title"] == "Supervised appointment"
        assert {
            "private_notes",
            "directions_url",
            "meeting_url",
            "reminder_rules",
        }.isdisjoint(parent_payload)
        assert related_before == (
            list(
                session.execute(
                    select(
                        CalendarEventGrant.member_id,
                        CalendarEventGrant.permission,
                    ).where(CalendarEventGrant.event_id == event.id)
                )
            ),
            list(
                session.execute(
                    select(
                        CalendarEventParticipant.member_id,
                        CalendarEventParticipant.role,
                        CalendarEventParticipant.response,
                    ).where(CalendarEventParticipant.event_id == event.id)
                )
            ),
        )
        assert session.get(CalendarEvent, event_id) is updated


def test_view_only_parent_cannot_supervise_child_personal_update(privacy_db) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["other_parent"])
        assert parent is not None
        session.add(
            UserModuleAccess(
                user_id=parent.id,
                module_key="calendar",
                can_view=True,
                can_manage=False,
            )
        )
        _, event = _create_child_event(session, ids)
        session.commit()

        with pytest.raises(CalendarError) as denied:
            update_event_no_commit(
                session,
                event=event,
                actor=parent,
                data=EventChanges(title="Not allowed"),
                expected_version=1,
                record_alerts=False,
            )
        assert (denied.value.code, denied.value.status_code) == ("forbidden", 403)
        session.rollback()
        assert session.get(CalendarEvent, event.id).version == 1


def test_sibling_and_other_household_cannot_update_child_personal_event(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        sibling = session.get(User, ids["sibling_user"])
        assert sibling is not None
        _, event = _create_child_event(session, ids)
        unrelated = household_with_owner(
            session,
            name="Unrelated home",
            timezone="Europe/Berlin",
        )
        unrelated_parent = session.get(User, unrelated.owner_user_id)
        assert unrelated_parent is not None
        session.commit()

        for actor in (sibling, unrelated_parent):
            with pytest.raises(CalendarError) as denied:
                update_event_no_commit(
                    session,
                    event=event,
                    actor=actor,
                    data=EventChanges(title="Not allowed"),
                    expected_version=1,
                    record_alerts=False,
                )
            assert (denied.value.code, denied.value.status_code) == ("not_found", 404)
        assert session.get(CalendarEvent, event.id).version == 1


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("private_notes", None),
        ("directions_url", None),
        ("meeting_url", ""),
        ("reminder_rules", []),
    ],
)
def test_supervising_parent_cannot_clear_creator_private_fields(
    privacy_db,
    field: str,
    value,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        assert parent is not None
        _, event = _create_child_event(session, ids)
        private_before = (
            event.private_notes,
            event.directions_url,
            event.meeting_url,
            event.reminder_rules_json,
        )
        session.commit()

        with pytest.raises(CalendarError) as denied:
            update_event_no_commit(
                session,
                event=event,
                actor=parent,
                data=EventChanges.model_validate({field: value}),
                expected_version=1,
                record_alerts=False,
            )
        assert (denied.value.code, denied.value.status_code) == ("forbidden", 403)
        session.rollback()
        stored = session.get(CalendarEvent, event.id)
        assert stored is not None
        assert stored.version == 1
        assert (
            stored.private_notes,
            stored.directions_url,
            stored.meeting_url,
            stored.reminder_rules_json,
        ) == private_before


@pytest.mark.parametrize("change_kind", ["organizer", "participants"])
def test_supervising_parent_cannot_reassign_or_widen_child_personal_event(
    privacy_db,
    change_kind: str,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        assert parent is not None
        child_member, event = _create_child_event(session, ids)
        parent_member = actor_member(session, parent)
        changes = (
            {"organizer_member_id": parent_member.id}
            if change_kind == "organizer"
            else {
                "participants": [
                    {"member_id": child_member.id, "role": "required"},
                    {"member_id": parent_member.id, "role": "optional"},
                ]
            }
        )
        session.commit()

        with pytest.raises(CalendarError) as denied:
            update_event_no_commit(
                session,
                event=event,
                actor=parent,
                data=EventChanges.model_validate(changes),
                expected_version=1,
                record_alerts=False,
            )
        assert (denied.value.code, denied.value.status_code) == ("forbidden", 403)
        session.rollback()
        stored = session.get(CalendarEvent, event.id)
        assert stored is not None
        assert stored.version == 1
        assert stored.organizer_member_id == child_member.id


def test_supervision_does_not_allow_parent_creation_on_behalf_of_child(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        child = session.get(User, ids["child_user"])
        assert parent is not None and child is not None
        child_member = actor_member(session, child)

        with pytest.raises(CalendarError) as denied:
            create_event_no_commit(
                session,
                actor=parent,
                data=_event_write(child_member.id, child_member.id),
                record_alerts=False,
            )
        assert (denied.value.code, denied.value.status_code) == ("forbidden", 403)


def test_supervision_does_not_allow_editing_another_parents_personal_event(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        owner = session.get(User, ids["owner"])
        other_parent = session.get(User, ids["other_parent"])
        assert owner is not None and other_parent is not None
        owner_member = actor_member(session, owner)
        event = create_event_no_commit(
            session,
            actor=owner,
            data=_event_write(owner_member.id, owner_member.id),
            record_alerts=False,
        )
        session.commit()

        with pytest.raises(CalendarError) as denied:
            update_event_no_commit(
                session,
                event=event,
                actor=other_parent,
                data=EventChanges(title="Not allowed"),
                expected_version=1,
                record_alerts=False,
            )
        assert (denied.value.code, denied.value.status_code) == ("not_found", 404)
        assert session.get(CalendarEvent, event.id).version == 1


def test_inactive_child_personal_event_is_not_a_supervised_update_exception(
    privacy_db,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        child_record = session.get(Child, ids["child"])
        assert parent is not None and child_record is not None
        _, event = _create_child_event(session, ids)
        child_record.active = False
        sync_household_members(session, household_id=ids["household"])
        session.commit()

        with pytest.raises(CalendarError) as denied:
            update_event_no_commit(
                session,
                event=event,
                actor=parent,
                data=EventChanges(title="Not allowed"),
                expected_version=1,
                record_alerts=False,
            )
        assert (denied.value.code, denied.value.status_code) == ("not_found", 404)
        session.rollback()
        assert session.get(CalendarEvent, event.id).version == 1


def test_parent_approval_can_still_publish_child_personal_event(privacy_db) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        assert parent is not None
        child_member, event = _create_child_event(session, ids)
        private_before = event.private_notes, event.reminder_rules_json

        updated = update_event_no_commit(
            session,
            event=event,
            actor=parent,
            data=EventChanges.model_validate(
                {
                    "scope": "family",
                    "screen_publication": {"mode": "title"},
                }
            ),
            expected_version=1,
            record_alerts=False,
        )

        assert updated.version == 2
        assert updated.scope == "family"
        assert updated.screen_mode == "title"
        assert updated.created_by_member_id == child_member.id
        assert updated.organizer_member_id == child_member.id
        assert (updated.private_notes, updated.reminder_rules_json) == private_before


@pytest.mark.parametrize("scope", ["selected", "family"])
def test_ordinary_selected_and_family_updates_remain_valid(
    privacy_db,
    scope: str,
) -> None:
    factory, ids = privacy_db
    with factory() as session:
        parent = session.get(User, ids["owner"])
        child = session.get(User, ids["child_user"])
        assert parent is not None and child is not None
        parent_member = actor_member(session, parent)
        child_member = actor_member(session, child)
        write = _event_write(parent_member.id, child_member.id).model_dump(mode="json")
        write["scope"] = scope
        event = create_event_no_commit(
            session,
            actor=parent,
            data=write,
            record_alerts=False,
        )

        updated = update_event_no_commit(
            session,
            event=event,
            actor=parent,
            data=EventChanges(title=f"Updated {scope}"),
            expected_version=1,
            record_alerts=False,
        )

        assert updated.version == 2
        assert updated.scope == scope
        assert updated.title == f"Updated {scope}"
