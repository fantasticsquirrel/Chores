from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import CalendarEvent, CalendarEventParticipant, CalendarMember
from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderMute,
)
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.modules import HouseholdModuleAccess, UserModuleAccess
from app.models.notifications import Notification
from app.schemas.calendar import EventChanges, EventWrite
from app.services.calendar.access import CalendarError
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alert_authorization import (
    calendar_notification_delivery_authorized,
)
from app.services.calendar.alerts import record_request_outcome
from app.services.calendar.availability import calculate_availability
from app.services.calendar.requests import (
    RequestActor,
    RequestDecision,
    create_request_no_commit,
    decide_request_no_commit,
)
from app.services.calendar.requests_publication import (
    availability_request_for_event,
    publish_approved_request,
)
from app.services.calendar.requests_validation import published_event_write
from app.services.calendar.writing import (
    create_event_no_commit,
    stored_event_write,
    update_event_no_commit,
)
from app.services.modules import ModuleService

_ = ALL_MODELS


@pytest.fixture
def calendar_session(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("SECRET_KEY", "c" * 32)
    get_settings.cache_clear()
    engine = create_engine(f"sqlite:///{tmp_path / 'conflict-notices.db'}")
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False, expire_on_commit=False) as session:
        household = Household(
            id=1, name="Home", timezone="UTC", owner_user_id=1
        )
        parent = User(
            id=1,
            household_id=1,
            email="parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT_ADMIN,
            active=True,
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )
        affected_child = Child(id=1, household_id=1, name="Alex", active=True)
        sibling_child = Child(id=2, household_id=1, name="Riley", active=True)
        session.add(household)
        session.flush()
        session.add_all((parent, affected_child, sibling_child))
        session.flush()
        affected_user = User(
            id=2,
            household_id=1,
            email="alex@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=affected_child.id,
            active=True,
            created_at=datetime(2026, 1, 2, tzinfo=UTC),
        )
        sibling_user = User(
            id=3,
            household_id=1,
            email="riley@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=sibling_child.id,
            active=True,
            created_at=datetime(2026, 1, 3, tzinfo=UTC),
        )
        session.add_all((affected_user, sibling_user))
        session.flush()
        ModuleService().ensure_catalog(session)
        session.add(
            HouseholdModuleAccess(
                household_id=1, module_key="calendar", enabled=True
            )
        )
        members = {
            "parent": CalendarMember(
                id="11111111-1111-1111-1111-111111111111",
                household_id=1,
                kind="parent",
                user_id=parent.id,
                display_name="Parent",
                accent="#111111",
            ),
            "affected": CalendarMember(
                id="22222222-2222-2222-2222-222222222222",
                household_id=1,
                kind="child",
                child_id=affected_child.id,
                display_name="Alex",
                accent="#222222",
            ),
            "sibling": CalendarMember(
                id="33333333-3333-3333-3333-333333333333",
                household_id=1,
                kind="child",
                child_id=sibling_child.id,
                display_name="Riley",
                accent="#333333",
            ),
        }
        session.add_all(members.values())
        session.flush()
        yield session, parent, affected_user, sibling_user, members
    engine.dispose()


def _event_payload(
    members: dict[str, CalendarMember],
    *,
    title: str,
    start: str,
    end: str,
    include_sibling: bool = False,
) -> dict:
    participant_ids = [members["affected"].id]
    if include_sibling:
        participant_ids.append(members["sibling"].id)
    return {
        "title": title,
        "scope": "selected",
        "time": {
            "all_day": False,
            "start": start,
            "end": end,
            "timezone": "UTC",
        },
        "organizer_member_id": members["parent"].id,
        "viewer_member_ids": participant_ids,
        "participants": [
            {"member_id": member_id, "role": "required"}
            for member_id in participant_ids
        ],
    }


def _conflict_token(
    session: Session,
    parent: User,
    event: dict,
    *,
    source_event: CalendarEvent | None = None,
) -> str:
    request = availability_request_for_event(
        event,
        source_event_id=source_event.id if source_event else None,
        source_expected_version=source_event.version if source_event else None,
    )
    assert request is not None
    preview = calculate_availability(session, parent, request)
    assert any(
        item["severity"] == "blocking" for item in preview["conflicts"]
    )
    return str(preview["conflict_acknowledgement_token"])


def _preview_token(session: Session, parent: User, event: dict) -> str:
    request = availability_request_for_event(
        event, source_event_id=None, source_expected_version=None
    )
    assert request is not None
    preview = calculate_availability(session, parent, request)
    return str(preview["conflict_acknowledgement_token"])


def _linked_notifications(session: Session, event_id: str) -> list[Notification]:
    return list(
        session.scalars(
            select(Notification)
            .join(
                CalendarNotificationLink,
                CalendarNotificationLink.notification_id == Notification.id,
            )
            .where(CalendarNotificationLink.event_id == event_id)
            .order_by(Notification.id)
        )
    )


def test_acknowledged_overlap_notifies_only_affected_attendee_generically(
    calendar_session,
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    busy = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _event_payload(
                members,
                title="Private therapy appointment",
                start="2027-01-15T10:00",
                end="2027-01-15T11:00",
            )
        ),
    )
    session.commit()
    candidate = _event_payload(
        members,
        title="Family errand",
        start="2027-01-15T10:30",
        end="2027-01-15T11:30",
        include_sibling=True,
    )
    token = _conflict_token(session, parent, candidate)

    saved = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(candidate),
        conflict_acknowledgement_token=token,
    )
    session.flush()

    notices = _linked_notifications(session, saved.id)
    conflicts = [item for item in notices if item.category == "calendar_conflict"]
    assert len(conflicts) == 1
    assert conflicts[0].user_id == affected_user.id
    assert conflicts[0].title == "Calendar conflict"
    assert conflicts[0].body == "A calendar item overlaps another item on your schedule."
    assert busy.title not in conflicts[0].title + conflicts[0].body
    assert "10:" not in conflicts[0].body
    assert not any(
        item.category == "calendar_conflict" and item.user_id == sibling_user.id
        for item in notices
    )
    assert {
        item.user_id for item in notices if item.category == "calendar_invitation"
    } == {affected_user.id, sibling_user.id}
    conflict = conflicts[0]
    assert calendar_notification_delivery_authorized(
        session,
        notification=conflict,
        user=affected_user,
        channel="in_app",
    )
    preference = get_or_create_preferences(session, user=affected_user)
    preference.conflict_alerts = False
    session.flush()
    assert not calendar_notification_delivery_authorized(
        session,
        notification=conflict,
        user=affected_user,
        channel="in_app",
    )
    preference.conflict_alerts = True
    participant = session.scalar(
        select(CalendarEventParticipant).where(
            CalendarEventParticipant.event_id == saved.id,
            CalendarEventParticipant.member_id == members["affected"].id,
        )
    )
    assert participant is not None
    participant.response = "declined"
    session.flush()
    assert not calendar_notification_delivery_authorized(
        session,
        notification=conflict,
        user=affected_user,
        channel="in_app",
    )
    participant.response = "needs_action"
    mute = CalendarReminderMute(
        household_id=saved.household_id,
        user_id=affected_user.id,
        event_id=saved.id,
    )
    session.add(mute)
    session.flush()
    assert not calendar_notification_delivery_authorized(
        session,
        notification=conflict,
        user=affected_user,
        channel="in_app",
    )
    session.delete(mute)
    session.flush()
    saved.status = "cancelled"
    session.flush()
    assert not calendar_notification_delivery_authorized(
        session,
        notification=conflict,
        user=affected_user,
        channel="in_app",
    )
    saved.status = "confirmed"
    link = session.get(CalendarNotificationLink, conflict.id)
    assert link is not None
    link.invalidated_at = datetime.now(UTC)
    session.flush()
    assert not calendar_notification_delivery_authorized(
        session,
        notification=conflict,
        user=affected_user,
        channel="in_app",
    )
    link.invalidated_at = None
    session.add(
        UserModuleAccess(
            user_id=affected_user.id,
            module_key="calendar",
            can_view=False,
            can_manage=False,
        )
    )
    session.flush()
    assert not calendar_notification_delivery_authorized(
        session,
        notification=conflict,
        user=affected_user,
        channel="in_app",
    )


def test_conflict_opt_out_and_failed_acknowledgements_create_no_conflict_notice(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _event_payload(
                members,
                title="Existing item",
                start="2027-01-15T10:00",
                end="2027-01-15T11:00",
            )
        ),
    )
    preference = get_or_create_preferences(session, user=affected_user)
    preference.conflict_alerts = False
    session.commit()
    candidate = _event_payload(
        members,
        title="Overlapping item",
        start="2027-01-15T10:30",
        end="2027-01-15T11:30",
    )

    with pytest.raises(CalendarError) as missing:
        create_event_no_commit(
            session,
            actor=parent,
            data=EventWrite.model_validate(candidate),
        )
    assert missing.value.code == "conflict_ack_required"
    session.rollback()
    with pytest.raises(CalendarError) as forged:
        create_event_no_commit(
            session,
            actor=parent,
            data=EventWrite.model_validate(candidate),
            conflict_acknowledgement_token="not-a-server-token",
        )
    assert forged.value.code == "conflict_changed"
    session.rollback()
    assert session.scalar(
        select(CalendarEvent.id).where(CalendarEvent.title == "Overlapping item")
    ) is None
    assert not any(
        item.category == "calendar_conflict"
        for item in session.scalars(select(Notification))
    )

    token = _conflict_token(session, parent, candidate)
    saved = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(candidate),
        conflict_acknowledgement_token=token,
    )
    session.flush()
    assert not any(
        item.category == "calendar_conflict"
        for item in _linked_notifications(session, saved.id)
    )


def test_conflict_replaces_duplicate_change_notice_for_only_affected_attendee(
    calendar_session,
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _event_payload(
                members,
                title="Existing item",
                start="2027-01-15T10:00",
                end="2027-01-15T11:00",
            )
        ),
    )
    target = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _event_payload(
                members,
                title="Move this item",
                start="2027-01-15T12:00",
                end="2027-01-15T13:00",
                include_sibling=True,
            )
        ),
    )
    session.commit()
    full_write = stored_event_write(session, target).model_dump(mode="json")
    full_write["time"] = {
        "all_day": False,
        "start": "2027-01-15T10:30",
        "end": "2027-01-15T11:30",
        "timezone": "UTC",
    }
    token = _conflict_token(session, parent, full_write, source_event=target)

    update_event_no_commit(
        session,
        event=target,
        actor=parent,
        data=EventChanges.model_validate({"time": full_write["time"]}),
        expected_version=1,
        conflict_acknowledgement_token=token,
    )
    session.flush()

    version_two = [
        item
        for item in _linked_notifications(session, target.id)
        if item.dedup_key and ":v2:" in item.dedup_key
    ]
    affected = [item for item in version_two if item.user_id == affected_user.id]
    sibling = [item for item in version_two if item.user_id == sibling_user.id]
    assert [item.category for item in affected] == ["calendar_conflict"]
    assert [item.category for item in sibling] == ["calendar_change"]
    assert all("Existing item" not in item.body for item in affected)


def test_stale_or_nonconflicting_client_token_cannot_produce_conflict_notice(
    calendar_session,
) -> None:
    session, parent, _, _, members = calendar_session
    busy = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _event_payload(
                members,
                title="Existing item",
                start="2027-01-15T10:00",
                end="2027-01-15T11:00",
            )
        ),
    )
    session.commit()
    overlapping = _event_payload(
        members,
        title="Stale overlap",
        start="2027-01-15T10:30",
        end="2027-01-15T11:30",
    )
    stale_token = _conflict_token(session, parent, overlapping)
    busy.version += 1
    session.flush()
    with pytest.raises(CalendarError) as stale:
        create_event_no_commit(
            session,
            actor=parent,
            data=EventWrite.model_validate(overlapping),
            conflict_acknowledgement_token=stale_token,
        )
    assert stale.value.code == "conflict_changed"
    session.rollback()
    assert not any(
        item.category == "calendar_conflict"
        for item in session.scalars(select(Notification))
    )

    clear = _event_payload(
        members,
        title="Clear item",
        start="2027-01-15T12:00",
        end="2027-01-15T13:00",
    )
    clear_token = _preview_token(session, parent, clear)
    saved = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(clear),
        conflict_acknowledgement_token=clear_token,
    )
    assert not any(
        item.category == "calendar_conflict"
        for item in _linked_notifications(session, saved.id)
    )


def test_approved_request_records_conflict_once_and_preserves_request_notice(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _event_payload(
                members,
                title="Existing private item",
                start="2027-01-15T10:00",
                end="2027-01-15T11:00",
            )
        ),
    )
    session.commit()
    request_actor = RequestActor(
        household_id=1,
        user_id=affected_user.id,
        role=affected_user.role.value,
        member_id=members["affected"].id,
        display_name=members["affected"].display_name,
        accent=members["affected"].accent,
    )
    created = create_request_no_commit(
        session,
        actor=request_actor,
        operation_id="conflict-request-create",
        kind="new_event",
        proposal={
            "title": "Shared appointment",
            "time": {
                "all_day": False,
                "start": "2027-01-15T10:30",
                "end": "2027-01-15T11:30",
                "timezone": "UTC",
            },
            "requested_scope": "selected",
            "suggested_member_ids": [members["affected"].id],
            "duration_minutes": 60,
            "public_description": None,
            "needs_ride": False,
            "recurrence": None,
            "private_fields_present": False,
        },
        requester_note=None,
        expires_at=datetime(2027, 1, 15, 10, 30, tzinfo=UTC),
    )
    decision_without_token = RequestDecision(decision="approve")
    candidate = published_event_write(created.request, decision_without_token)
    token = _conflict_token(session, parent, candidate)
    decision = RequestDecision(
        decision="approve", conflict_acknowledgement_token=token
    )

    def publish(data, source_id, source_version, conflict_token):
        return publish_approved_request(
            session,
            actor=parent,
            kind=created.request.kind,
            recurrence_scope=created.request.recurrence_scope,
            original_occurrence_key=created.request.original_occurrence_key,
            event_data=data,
            source_event_id=source_id,
            source_expected_version=source_version,
            conflict_token=conflict_token,
        )

    def notice(row, outcome, event_record):
        return record_request_outcome(
            session,
            household_id=parent.household_id,
            actor=parent,
            request=row,
            outcome=outcome,
            published_event=event_record,
        )

    approved = decide_request_no_commit(
        session,
        actor=RequestActor(
            household_id=1,
            user_id=parent.id,
            role=parent.role.value,
            member_id=members["parent"].id,
            display_name=members["parent"].display_name,
            accent=members["parent"].accent,
        ),
        request=created.request,
        expected_version=1,
        operation_id="conflict-request-approve",
        decision=decision,
        publish_event=publish,
        record_notice=notice,
    )
    assert approved.published_event is not None
    event_id = approved.published_event["id"]
    linked = _linked_notifications(session, event_id)
    assert [
        item.category for item in linked if item.user_id == affected_user.id
    ] == ["calendar_conflict", "calendar_request"]

    replay = decide_request_no_commit(
        session,
        actor=RequestActor(
            household_id=1,
            user_id=parent.id,
            role=parent.role.value,
            member_id=members["parent"].id,
            display_name=members["parent"].display_name,
            accent=members["parent"].accent,
        ),
        request=created.request,
        expected_version=1,
        operation_id="conflict-request-approve",
        decision=decision,
        publish_event=publish,
        record_notice=notice,
    )
    assert replay.replayed is True
    assert len(_linked_notifications(session, event_id)) == len(linked)
