from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Barrier

import pytest
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar import CalendarEvent, CalendarMember
from app.models.calendar_requests import CalendarRequest, CalendarRequestOperation
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.models.notifications import Notification
from app.schemas.calendar import EventWrite
from app.services.calendar.access import CalendarError, pack_event
from app.services.calendar.alerts import record_request_outcome
from app.services.calendar.requests import (
    ConflictApprovalRequired,
    RequestActor,
    RequestDecision,
    RequestForbidden,
    StaleRequestVersion,
    create_request_no_commit,
    decide_request_no_commit,
)
from app.services.calendar.requests_publication import publish_approved_request
from app.services.calendar.writing import create_event_no_commit
from app.services.modules import ModuleService


_ = ALL_MODELS


@pytest.fixture
def approval_race_db(tmp_path: Path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'request-race.sqlite'}",
        connect_args={"check_same_thread": False, "timeout": 10},
    )
    event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with factory() as session:
        household = Household(
            id=1, name="Race home", timezone="Europe/Berlin", owner_user_id=1
        )
        parent_one = User(
            id=1,
            household_id=1,
            email="parent-one@example.test",
            password_hash="unused",
            role=UserRole.PARENT_ADMIN,
            active=True,
        )
        session.add(household)
        session.flush()
        session.add(parent_one)
        session.flush()
        child = Child(id=1, household_id=1, name="Alex", active=True)
        sibling = Child(id=2, household_id=1, name="Riley", active=True)
        session.add_all((child, sibling))
        session.flush()
        parent_two = User(
            id=2,
            household_id=1,
            email="parent-two@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            active=True,
        )
        child_user = User(
            id=3,
            household_id=1,
            email="alex@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=child.id,
            active=True,
        )
        sibling_user = User(
            id=4,
            household_id=1,
            email="riley@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=sibling.id,
            active=True,
        )
        session.add_all((parent_two, child_user, sibling_user))
        session.flush()
        members = {
            1: CalendarMember(
                id="11111111-1111-1111-1111-111111111111",
                household_id=1,
                kind="parent",
                user_id=1,
                display_name="Parent One",
                accent="#111111",
            ),
            2: CalendarMember(
                id="22222222-2222-2222-2222-222222222222",
                household_id=1,
                kind="parent",
                user_id=2,
                display_name="Parent Two",
                accent="#222222",
            ),
            3: CalendarMember(
                id="33333333-3333-3333-3333-333333333333",
                household_id=1,
                kind="child",
                child_id=1,
                display_name="Alex",
                accent="#333333",
            ),
            4: CalendarMember(
                id="44444444-4444-4444-4444-444444444444",
                household_id=1,
                kind="child",
                child_id=2,
                display_name="Riley",
                accent="#444444",
            ),
        }
        session.add_all(members.values())
        service = ModuleService()
        service.ensure_catalog(session)
        service.set_household_access(
            session, household_id=1, module_key="calendar", enabled=True
        )
        start = (datetime.now(UTC) + timedelta(days=3)).replace(
            hour=15, minute=0, second=0, microsecond=0
        )
        personal = create_event_no_commit(
            session,
            actor=child_user,
            data=EventWrite.model_validate(
                {
                    "title": "Private swim idea",
                    "scope": "personal",
                    "time": {
                        "all_day": False,
                        "start": start.replace(tzinfo=None).isoformat(timespec="minutes"),
                        "end": (start + timedelta(hours=1)).replace(tzinfo=None).isoformat(timespec="minutes"),
                        "timezone": "UTC",
                    },
                    "organizer_member_id": members[3].id,
                    "viewer_member_ids": [],
                    "participants": [{"member_id": members[3].id, "role": "required"}],
                    "guests": [],
                    "description": "Private draft description",
                    "private_notes": "Never publish this note",
                    "place": "Private address",
                    "directions_url": "https://private.example.test/directions",
                    "meeting_url": "https://private.example.test/meeting",
                    "tags": [],
                    "busy_mode": "busy",
                    "recurrence": None,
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
            record_alerts=False,
        )
        child_actor = actor_for(child_user, members[3])
        request = create_request_no_commit(
            session,
            actor=child_actor,
            operation_id="create-promotion",
            kind="promote_event",
            proposal={
                "title": "Family swim",
                "time": {
                    "all_day": False,
                    "start": personal.start_local,
                    "end": personal.end_local,
                    "timezone": "UTC",
                },
                "requested_scope": "family",
                "suggested_member_ids": [members[3].id],
                "duration_minutes": 60,
                "public_description": "Swim together",
                "needs_ride": False,
                "recurrence": None,
                "private_fields_present": True,
            },
            requester_note="This decision note is private",
            expires_at=personal.start_utc,
            source_event_id=personal.id,
            source_event_version=personal.version,
        )
        session.commit()
        fixture = {
            "request_id": request.request.id,
            "event_id": personal.id,
            "parent_one": parent_one.id,
            "parent_two": parent_two.id,
            "sibling": sibling_user.id,
        }
    try:
        yield factory, fixture
    finally:
        engine.dispose()


def actor_for(user: User, member: CalendarMember, *, can_manage: bool = True) -> RequestActor:
    return RequestActor(
        user.household_id,
        user.id,
        user.role.value,
        member.id,
        member.display_name,
        member.accent,
        can_manage,
    )


def approve_with_real_publication(
    session: Session,
    *,
    user: User,
    actor: RequestActor,
    request: CalendarRequest,
    operation_id: str,
    conflict_token: str | None,
):
    return decide_request_no_commit(
        session,
        actor=actor,
        request=request,
        expected_version=1,
        operation_id=operation_id,
        decision=RequestDecision(
            decision="approve",
            conflict_acknowledgement_token=conflict_token,
        ),
        publish_event=lambda data, source_id, source_version, token: publish_approved_request(
            session,
            actor=user,
            kind=request.kind,
            recurrence_scope=request.recurrence_scope,
            original_occurrence_key=request.original_occurrence_key,
            event_data=data,
            source_event_id=source_id,
            source_expected_version=source_version,
            conflict_token=token,
        ),
        record_notice=lambda row, outcome, event_record: record_request_outcome(
            session,
            household_id=user.household_id,
            actor=user,
            request=row,
            outcome=outcome,
            published_event=event_record,
        ),
    )


def test_two_parents_approve_same_promotion_once_with_one_notice_set_and_private_guards(
    approval_race_db,
) -> None:
    factory, ids = approval_race_db
    barrier = Barrier(2)
    private_field_names = {
        "private_notes",
        "reminder_rules",
        "directions_url",
        "meeting_url",
    }
    private_values = {
        "Private swim idea",
        "Private draft description",
        "Private address",
        "Never publish this note",
        "This decision note is private",
        "https://private.example.test/directions",
        "https://private.example.test/meeting",
    }

    def assert_private_data_absent(payload) -> None:
        if isinstance(payload, dict):
            assert private_field_names.isdisjoint(payload)
            for value in payload.values():
                assert_private_data_absent(value)
        elif isinstance(payload, (list, tuple, set)):
            for value in payload:
                assert_private_data_absent(value)
        elif isinstance(payload, str):
            assert all(private_value not in payload for private_value in private_values)

    def approve(user_id: int, operation_id: str):
        with factory() as session:
            user = session.get(User, user_id)
            member = session.scalar(
                select(CalendarMember).where(CalendarMember.user_id == user_id)
            )
            actor = actor_for(user, member)
            request = session.get(CalendarRequest, ids["request_id"])
            barrier.wait(timeout=10)

            def publish(data, source_id, source_version, token):
                return publish_approved_request(
                    session,
                    actor=user,
                    kind=request.kind,
                    recurrence_scope=request.recurrence_scope,
                    original_occurrence_key=request.original_occurrence_key,
                    event_data=data,
                    source_event_id=source_id,
                    source_expected_version=source_version,
                    conflict_token=token,
                )

            def notice(row, outcome, event_record):
                record_request_outcome(
                    session,
                    household_id=1,
                    actor=user,
                    request=row,
                    outcome=outcome,
                    published_event=event_record,
                )

            try:
                result = decide_request_no_commit(
                    session,
                    actor=actor,
                    request=request,
                    expected_version=1,
                    operation_id=operation_id,
                    decision=RequestDecision(
                        decision="approve",
                        source_event_expected_version=1,
                    ),
                    publish_event=publish,
                    record_notice=notice,
                )
                session.commit()
                return "winner", result.published_event
            except StaleRequestVersion:
                session.rollback()
                return "stale", None

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(
            pool.map(
                lambda values: approve(*values),
                ((ids["parent_one"], "approve-one"), (ids["parent_two"], "approve-two")),
            )
        )
    assert sorted(item[0] for item in outcomes) == ["stale", "winner"]
    winner_payload = next(item[1] for item in outcomes if item[0] == "winner")
    assert winner_payload["id"] == ids["event_id"]
    assert "private_notes" not in winner_payload
    assert "reminder_rules" not in winner_payload
    assert "directions_url" not in winner_payload
    assert "meeting_url" not in winner_payload
    assert_private_data_absent(winner_payload)

    with factory() as session:
        request = session.get(CalendarRequest, ids["request_id"])
        event_row = session.get(CalendarEvent, ids["event_id"])
        assert request.state == "approved" and request.version == 2
        assert request.published_event_id == ids["event_id"]
        assert session.scalar(select(func.count(CalendarEvent.id))) == 1
        assert event_row.scope == "family"
        assert event_row.private_notes == "Never publish this note"
        assert event_row.reminder_rules_json != "[]"
        assert event_row.directions_url == "https://private.example.test/directions"
        assert event_row.meeting_url == "https://private.example.test/meeting"

        creator_member = session.get(CalendarMember, event_row.created_by_member_id)
        creator = session.scalar(
            select(User).where(
                User.household_id == event_row.household_id,
                User.child_id == creator_member.child_id,
            )
        )
        packed_for_creator = pack_event(
            session, event=event_row, actor=creator, include_private=True
        )
        assert packed_for_creator["private_notes"] == "Never publish this note"
        assert packed_for_creator["directions_url"] == (
            "https://private.example.test/directions"
        )
        assert packed_for_creator["meeting_url"] == (
            "https://private.example.test/meeting"
        )
        assert packed_for_creator["reminder_rules"] == [
            {
                "kind": "offset",
                "amount": 30,
                "unit": "minutes",
                "channels": ["in_app"],
            }
        ]

        for parent_id in (ids["parent_one"], ids["parent_two"]):
            packed_for_parent = pack_event(
                session,
                event=event_row,
                actor=session.get(User, parent_id),
                include_private=True,
            )
            assert_private_data_absent(packed_for_parent)

        decision_operations = session.scalars(
            select(CalendarRequestOperation).where(
                CalendarRequestOperation.action == "decision",
                CalendarRequestOperation.completed_at.is_not(None),
            )
        ).all()
        assert len(decision_operations) == 1
        notifications = session.scalars(select(Notification)).all()
        assert len(notifications) == 2
        assert all("private" not in (row.title + row.body).lower() for row in notifications)
        for notification in notifications:
            assert_private_data_absent(
                {
                    "title": notification.title,
                    "body": notification.body,
                    "link_url": notification.link_url,
                    "dedup_key": notification.dedup_key,
                }
            )
        sibling = session.get(User, ids["sibling"])
        packed_for_sibling = pack_event(
            session, event=event_row, actor=sibling, include_private=True
        )
        assert "private_notes" not in packed_for_sibling
        assert "reminder_rules" not in packed_for_sibling
        assert "directions_url" not in packed_for_sibling
        assert_private_data_absent(packed_for_sibling)

        winner = decision_operations[0]
        assert_private_data_absent(winner.response_json)
        winner_user = session.get(User, winner.actor_user_id)
        winner_member = session.scalar(
            select(CalendarMember).where(CalendarMember.user_id == winner.actor_user_id)
        )
        before_notifications = session.scalar(select(func.count(Notification.id)))
        replay = decide_request_no_commit(
            session,
            actor=actor_for(winner_user, winner_member),
            request=request,
            expected_version=1,
            operation_id=winner.operation_id,
            decision=RequestDecision(
                decision="approve", source_event_expected_version=1
            ),
            publish_event=lambda *_: pytest.fail("replay republished event"),
            record_notice=lambda *_: pytest.fail("replay duplicated notices"),
        )
        assert replay.replayed is True
        assert replay.published_event["id"] == ids["event_id"]
        assert_private_data_absent(replay.published_event)
        assert session.scalar(select(func.count(Notification.id))) == before_notifications

        with pytest.raises(RequestForbidden):
            decide_request_no_commit(
                session,
                actor=actor_for(winner_user, winner_member, can_manage=False),
                request=request,
                expected_version=1,
                operation_id=winner.operation_id,
                decision=RequestDecision(
                    decision="approve", source_event_expected_version=1
                ),
                publish_event=lambda *_: pytest.fail("revoked replay republished"),
                record_notice=lambda *_: pytest.fail("revoked replay notified"),
            )


def test_real_conflict_challenge_acceptance_and_changed_token_rollback(
    approval_race_db,
) -> None:
    factory, ids = approval_race_db
    with factory() as session:
        parent = session.get(User, ids["parent_one"])
        parent_member = session.scalar(
            select(CalendarMember).where(CalendarMember.user_id == parent.id)
        )
        child = session.get(User, 3)
        child_member = session.scalar(
            select(CalendarMember).where(CalendarMember.child_id == child.child_id)
        )
        personal = session.get(CalendarEvent, ids["event_id"])
        child_actor = actor_for(child, child_member)
        proposal = {
            "title": "Overlapping family plan",
            "time": {
                "all_day": False,
                "start": personal.start_local,
                "end": personal.end_local,
                "timezone": personal.timezone,
            },
            "requested_scope": "family",
            "suggested_member_ids": [child_member.id],
            "duration_minutes": 60,
            "public_description": "Public only",
            "needs_ride": False,
            "recurrence": None,
            "private_fields_present": False,
        }
        first = create_request_no_commit(
            session,
            actor=child_actor,
            operation_id="conflict-request-one",
            kind="new_event",
            proposal=proposal,
            requester_note=None,
            expires_at=personal.start_utc,
        ).request
        session.commit()
        parent_actor = actor_for(parent, parent_member)
        with pytest.raises(ConflictApprovalRequired) as challenge:
            approve_with_real_publication(
                session,
                user=parent,
                actor=parent_actor,
                request=first,
                operation_id="conflict-approve-one",
                conflict_token=None,
            )
        token = challenge.value.extra["conflict_token"]
        assert token.startswith("v1.")
        assert challenge.value.extra["conflicts"]
        session.rollback()
        first = session.get(CalendarRequest, first.id)
        approved = approve_with_real_publication(
            session,
            user=parent,
            actor=parent_actor,
            request=first,
            operation_id="conflict-approve-one",
            conflict_token=token,
        )
        session.commit()
        assert approved.request.state == "approved"

        second = create_request_no_commit(
            session,
            actor=child_actor,
            operation_id="conflict-request-two",
            kind="new_event",
            proposal={**proposal, "title": "Changed conflict plan"},
            requester_note=None,
            expires_at=personal.start_utc,
        ).request
        session.commit()
        with pytest.raises(ConflictApprovalRequired) as second_challenge:
            approve_with_real_publication(
                session,
                user=parent,
                actor=parent_actor,
                request=second,
                operation_id="conflict-approve-two",
                conflict_token=None,
            )
        stale_token = second_challenge.value.extra["conflict_token"]
        session.rollback()
        event_count = session.scalar(select(func.count(CalendarEvent.id)))
        personal = session.get(CalendarEvent, ids["event_id"])
        personal.version += 1
        session.commit()

        second = session.get(CalendarRequest, second.id)
        with pytest.raises(CalendarError) as changed:
            approve_with_real_publication(
                session,
                user=parent,
                actor=parent_actor,
                request=second,
                operation_id="conflict-approve-two",
                conflict_token=stale_token,
            )
        assert changed.value.code == "conflict_changed"
        session.rollback()
        second = session.get(CalendarRequest, second.id)
        assert second.state == "pending" and second.version == 1
        assert session.scalar(select(func.count(CalendarEvent.id))) == event_count
