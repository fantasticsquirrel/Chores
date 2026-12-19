from __future__ import annotations

from copy import deepcopy
import json

import pytest
from sqlalchemy import select

from app.models.calendar import CalendarEvent, CalendarMember, CalendarRecurrenceException
from app.models.calendar_requests import CalendarRequest
from app.models.identity import User
from app.schemas.calendar import EventChanges
from app.schemas.calendar_requests import DecideCalendarRequest
from app.services.calendar.access import CalendarError
from app.services.calendar.requests import (
    RequestDecision,
    RequestForbidden,
    decide_request_no_commit,
)
from app.services.calendar.requests_publication import (
    publish_approved_request,
    validate_request_source_for_approval,
)
from app.services.calendar.writing import update_event_no_commit
from test_calendar_occurrence_promotion import (
    OCCURRENCE_KEY,
    _create_occurrence_request,
    deterministic_request_clock,
)
from test_calendar_requests_integration import actor_for, approval_race_db


def _candidate(
    request: CalendarRequest,
    *,
    member_ids: list[str],
    recurrence: dict | None = None,
    organizer_member_id: str | None = None,
    include_organizer: bool = False,
) -> dict:
    payload = {
        "title": request.proposal["title"],
        "scope": "selected",
        "time": request.proposal["time"],
        "viewer_member_ids": member_ids,
        "participants": [
            {"member_id": member_id, "role": "required"}
            for member_id in member_ids
        ],
        "guests": [{"display_name": "Coach Lee", "role": "optional"}],
        "description": request.proposal.get("public_description"),
        "place": "Community pool",
        "color": "#123abc",
        "tags": ["Swimming"],
        "busy_mode": "busy",
        "recurrence": recurrence,
        "transport_legs": [],
        "resource_reservations": [],
        "screen_publication": {"mode": "hidden"},
        "source_links": [],
    }
    if include_organizer:
        payload["organizer_member_id"] = organizer_member_id
    validated = DecideCalendarRequest.model_validate(
        {
            "operation_id": "validated-owner-approval",
            "expected_version": request.version,
            "decision": "edit_and_approve",
            "source_event_expected_version": request.source_event_version,
            "published_event": payload,
        }
    )
    assert validated.published_event is not None
    return validated.published_event.model_dump(mode="json")


def _decide(
    session,
    *,
    request: CalendarRequest,
    parent: User,
    candidate: dict,
    operation_id: str,
    can_manage: bool = True,
):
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
        actor=actor_for(parent, parent_member, can_manage=can_manage),
        request=request,
        expected_version=request.version,
        operation_id=operation_id,
        decision=RequestDecision(
            decision="edit_and_approve",
            source_event_expected_version=request.source_event_version,
            published_event=candidate,
        ),
        publish_event=publish,
        record_notice=lambda *_: None,
    )


def test_second_parent_edit_approval_preserves_child_owner_and_private_settings(
    approval_race_db,
) -> None:
    factory, ids = approval_race_db
    with factory() as session:
        request = session.get(CalendarRequest, ids["request_id"])
        source = session.get(CalendarEvent, ids["event_id"])
        child_owner = source.organizer_member_id
        candidate = _candidate(
            request,
            member_ids=[request.requester_member_id],
        )
        assert candidate["organizer_member_id"] is None
        assert candidate["private_notes"] is None
        assert candidate["directions_url"] is None
        assert candidate["meeting_url"] is None
        assert candidate["reminder_rules"] == []

        approved = _decide(
            session,
            request=request,
            parent=session.get(User, ids["parent_two"]),
            candidate=candidate,
            operation_id="owner-preserving-edit-approval",
        )
        session.commit()

        stored = session.get(CalendarEvent, ids["event_id"])
        assert approved.published_event["id"] == stored.id
        assert stored.organizer_member_id == child_owner
        assert stored.created_by_member_id == child_owner
        assert stored.private_notes == "Never publish this note"
        assert stored.directions_url == "https://private.example.test/directions"
        assert stored.meeting_url == "https://private.example.test/meeting"
        assert json.loads(stored.reminder_rules_json)[0]["amount"] == 30
        assert stored.place == "Community pool"
        assert stored.color == "#123abc"
        assert json.loads(stored.tags_json) == ["Swimming"]
        assert [
            (guest["display_name"], guest["role"])
            for guest in approved.published_event["guests"]
        ] == [("Coach Lee", "optional")]
        assert {
            "private_notes",
            "directions_url",
            "meeting_url",
            "reminder_rules",
        }.isdisjoint(approved.published_event)


def test_approval_rejects_explicit_takeover_and_direct_null_patch(
    approval_race_db,
) -> None:
    factory, ids = approval_race_db
    with factory() as session:
        request = session.get(CalendarRequest, ids["request_id"])
        source = session.get(CalendarEvent, ids["event_id"])
        parent = session.get(User, ids["parent_two"])
        parent_member = session.scalar(
            select(CalendarMember).where(CalendarMember.user_id == parent.id)
        )
        candidate = _candidate(
            request,
            member_ids=[request.requester_member_id],
            organizer_member_id=parent_member.id,
            include_organizer=True,
        )

        with pytest.raises(CalendarError) as takeover:
            _decide(
                session,
                request=request,
                parent=parent,
                candidate=candidate,
                operation_id="reject-owner-takeover",
            )
        assert takeover.value.code == "forbidden"
        assert takeover.value.message == (
            "A supervised personal event cannot be reassigned."
        )
        session.rollback()
        assert session.get(CalendarRequest, ids["request_id"]).state == "pending"
        assert session.get(CalendarEvent, ids["event_id"]).version == 1

        with pytest.raises(CalendarError) as explicit_null:
            update_event_no_commit(
                session,
                event=session.get(CalendarEvent, ids["event_id"]),
                actor=parent,
                data=EventChanges(organizer_member_id=None),
                expected_version=1,
                record_alerts=False,
            )
        assert explicit_null.value.code == "forbidden"
        assert explicit_null.value.message == (
            "A supervised personal event cannot be reassigned."
        )


def test_decision_still_requires_authorized_managing_parent(approval_race_db) -> None:
    factory, ids = approval_race_db
    with factory() as session:
        request = session.get(CalendarRequest, ids["request_id"])
        candidate = _candidate(
            request,
            member_ids=[request.requester_member_id],
        )
        with pytest.raises(RequestForbidden) as rejected:
            _decide(
                session,
                request=request,
                parent=session.get(User, ids["parent_two"]),
                candidate=candidate,
                operation_id="unauthorized-owner-approval",
                can_manage=False,
            )
        assert rejected.value.message == "Only a managing parent can decide requests."
        assert request.state == "pending"
        assert session.get(CalendarEvent, ids["event_id"]).version == 1


def test_occurrence_approval_rejects_explicit_organizer_takeover(
    approval_race_db,
    deterministic_request_clock,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        parent = session.get(User, 2)
        parent_member = session.scalar(
            select(CalendarMember).where(CalendarMember.user_id == parent.id)
        )
        candidate = _candidate(
            request,
            member_ids=list(request.proposal["suggested_member_ids"]),
            organizer_member_id=parent_member.id,
            include_organizer=True,
        )
        request_id, source_id = request.id, source.id
        session.commit()

        with pytest.raises(CalendarError) as rejected:
            _decide(
                session,
                request=session.get(CalendarRequest, request_id),
                parent=parent,
                candidate=candidate,
                operation_id="reject-occurrence-owner-takeover",
            )
        assert rejected.value.code == "forbidden"
        assert rejected.value.message == (
            "A supervised personal event cannot be reassigned."
        )
        session.rollback()
        assert session.get(CalendarRequest, request_id).state == "pending"
        assert session.get(CalendarEvent, source_id).version == 1
        assert session.scalar(
            select(CalendarRecurrenceException).where(
                CalendarRecurrenceException.event_id == source_id
            )
        ) is None


@pytest.mark.parametrize("scope", ["occurrence", "following"])
def test_recurring_approval_preserves_owner_for_detachment_and_following(
    approval_race_db,
    deterministic_request_clock,
    scope: str,
) -> None:
    factory, _ = approval_race_db
    with factory() as session:
        _, _, source, request = _create_occurrence_request(session)
        source_id = source.id
        owner_id = source.organizer_member_id
        recurrence = json.loads(source.recurrence_json)
        request.recurrence_scope = scope
        proposal = deepcopy(request.proposal)
        proposal["recurrence"] = recurrence
        if scope == "occurrence":
            proposal["time"] = {
                "all_day": False,
                "start": OCCURRENCE_KEY,
                "end": "2027-01-12T17:00",
                "timezone": "Europe/Berlin",
            }
        request.proposal = proposal
        candidate = _candidate(
            request,
            member_ids=list(request.proposal["suggested_member_ids"]),
            recurrence=recurrence,
        )
        request_id = request.id
        session.commit()

        approved = _decide(
            session,
            request=session.get(CalendarRequest, request_id),
            parent=session.get(User, 2),
            candidate=candidate,
            operation_id=f"owner-preserving-{scope}-approval",
        )
        published_id = approved.published_event["id"]
        session.commit()

        stored_source = session.get(CalendarEvent, source_id)
        published = session.get(CalendarEvent, published_id)
        assert published.organizer_member_id == owner_id
        assert published.created_by_member_id == owner_id
        assert published.private_notes == "Bring the private locker key"
        assert stored_source.organizer_member_id == owner_id
        assert stored_source.private_notes == "Bring the private locker key"
        if scope == "occurrence":
            assert published.recurrence_json is None
            assert session.scalar(
                select(CalendarRecurrenceException).where(
                    CalendarRecurrenceException.event_id == source_id,
                    CalendarRecurrenceException.original_occurrence_key
                    == OCCURRENCE_KEY,
                )
            ) is not None
        else:
            assert published.id != source_id
            assert published.series_parent_id == source_id
            assert published.recurrence_json is not None
