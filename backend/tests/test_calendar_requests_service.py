from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from threading import Barrier
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.db import Base
from app.models.calendar_requests import (
    CalendarRequest,
    CalendarRequestOperation,
    CalendarRequestRevision,
)
from app.services.calendar import requests as requests_service
from app.services.calendar.requests import (
    CalendarRequestError,
    ConflictApprovalRequired,
    OperationReused,
    Publication,
    RequestActor,
    RequestDecision,
    RequestNotFound,
    StaleRequestVersion,
    create_request_no_commit,
    decide_request_no_commit,
    expire_due_requests_no_commit,
    list_requests,
    pack_request,
    revise_request_no_commit,
    withdraw_request_no_commit,
)


BERLIN = ZoneInfo("Europe/Berlin")
DAY_BEFORE_SWIM = datetime(2026, 12, 18, 10, tzinfo=BERLIN)
REQUEST_EXPIRY = datetime(2026, 12, 19, 10, tzinfo=BERLIN)


def _set_request_clock(monkeypatch: pytest.MonkeyPatch, now: datetime) -> None:
    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return now.replace(tzinfo=None)
            return now.astimezone(tz)

    monkeypatch.setattr(requests_service, "datetime", FrozenDateTime)


@pytest.fixture(autouse=True)
def deterministic_request_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    _set_request_clock(monkeypatch, DAY_BEFORE_SWIM)


def _proposal(*, title: str = "Saturday swim", private_fields_present: bool = True) -> dict:
    return {
        "title": title,
        "time": {
            "all_day": False,
            "start": "2026-12-19T10:00",
            "end": "2026-12-19T11:00",
            "timezone": "Europe/Berlin",
        },
        "requested_scope": "family",
        "suggested_member_ids": ["member-child", "member-parent"],
        "duration_minutes": 60,
        "public_description": "Swim practice",
        "needs_ride": True,
        "recurrence": None,
        "private_fields_present": private_fields_present,
    }


@pytest.fixture
def request_db(tmp_path: Path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'requests.sqlite'}",
        connect_args={"check_same_thread": False, "timeout": 5},
    )
    CalendarRequest.__table__.create(engine)
    CalendarRequestRevision.__table__.create(engine)
    CalendarRequestOperation.__table__.create(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    try:
        yield factory
    finally:
        engine.dispose()


@pytest.fixture
def child_actor() -> RequestActor:
    return RequestActor(
        household_id=1,
        user_id=11,
        role="CHILD",
        member_id="member-child",
        display_name="Child",
        accent="#7C3AED",
    )


@pytest.fixture
def parent_actor() -> RequestActor:
    return RequestActor(
        household_id=1,
        user_id=12,
        role="PARENT",
        member_id="member-parent",
        display_name="Parent",
        accent="#0EA5E9",
    )


def _create(session: Session, actor: RequestActor, *, operation_id: str = "request-create"):
    result = create_request_no_commit(
        session,
        actor=actor,
        operation_id=operation_id,
        kind="new_event",
        proposal=_proposal(),
        requester_note="Please say yes; this is private",
        expires_at=REQUEST_EXPIRY,
    )
    session.commit()
    return result


def test_create_revise_and_pack_keep_history_and_notes_private(
    request_db, child_actor, parent_actor
) -> None:
    with request_db() as session:
        created = _create(session, child_actor)
        assert created.replayed is False
        request = created.request
        assert request.version == 1
        assert session.scalar(
            select(CalendarRequestRevision).where(
                CalendarRequestRevision.request_id == request.id,
                CalendarRequestRevision.version == 1,
            )
        ) is not None

        packed_for_parent = pack_request(session, request=request, actor=parent_actor)
        assert packed_for_parent["requester_note"] == "Please say yes; this is private"
        assert "revision_history" not in packed_for_parent
        view_only_parent = RequestActor(
            parent_actor.household_id,
            99,
            "PARENT",
            "member-view-only",
            "Viewer",
            "#123456",
            False,
        )
        assert pack_request(
            session, request=request, actor=view_only_parent
        )["allowed_actions"] == ["view"]

        with pytest.raises(RequestNotFound):
            pack_request(
                session,
                request=request,
                actor=RequestActor(1, 13, "CHILD", "member-sibling", "Sibling", "#fff"),
            )

        revised = revise_request_no_commit(
            session,
            actor=child_actor,
            request=request,
            expected_version=1,
            operation_id="request-revise",
            proposal=_proposal(title="Sunday swim"),
            requester_note="New private note",
        )
        session.commit()
        assert revised.request.version == 2
        assert revised.request.state == "pending"
        revisions = session.scalars(
            select(CalendarRequestRevision)
            .where(CalendarRequestRevision.request_id == request.id)
            .order_by(CalendarRequestRevision.version)
        ).all()
        assert [row.version for row in revisions] == [1, 2]
        assert revisions[0].proposal["title"] == "Saturday swim"
        assert revisions[1].proposal["title"] == "Sunday swim"


def test_idempotency_replays_same_body_and_rejects_reuse(
    request_db, child_actor
) -> None:
    with request_db() as session:
        first = _create(session, child_actor, operation_id="same-operation")
        replay = create_request_no_commit(
            session,
            actor=child_actor,
            operation_id="same-operation",
            kind="new_event",
            proposal=_proposal(),
            requester_note="Please say yes; this is private",
            expires_at=REQUEST_EXPIRY,
        )
        assert replay.replayed is True
        assert replay.request.id == first.request.id

        with pytest.raises(OperationReused):
            create_request_no_commit(
                session,
                actor=child_actor,
                operation_id="same-operation",
                kind="new_event",
                proposal=_proposal(title="Different body"),
                requester_note="Please say yes; this is private",
                expires_at=REQUEST_EXPIRY,
            )


@pytest.mark.parametrize(
    "now",
    [REQUEST_EXPIRY, REQUEST_EXPIRY + timedelta(seconds=1)],
    ids=["at-expiry", "past-expiry"],
)
def test_create_rejects_creation_at_or_past_expiry(
    request_db, child_actor, monkeypatch, now
) -> None:
    _set_request_clock(monkeypatch, now)
    with request_db() as session:
        with pytest.raises(CalendarRequestError, match="must start in the future"):
            create_request_no_commit(
                session,
                actor=child_actor,
                operation_id="invalid-expiry",
                kind="new_event",
                proposal=_proposal(),
                requester_note=None,
                expires_at=REQUEST_EXPIRY,
            )


def test_create_accepts_creation_before_expiry(request_db, child_actor) -> None:
    with request_db() as session:
        created = create_request_no_commit(
            session,
            actor=child_actor,
            operation_id="future-expiry",
            kind="new_event",
            proposal=_proposal(),
            requester_note=None,
            expires_at=REQUEST_EXPIRY,
        )

        assert created.request.expires_at == REQUEST_EXPIRY


def test_clear_approval_needs_no_token_and_publishes_once_without_private_fields(
    request_db, child_actor, parent_actor
) -> None:
    published: list[dict] = []
    notices: list[tuple[str, str | None]] = []

    def publish(payload: dict, source_event_id: str | None, expected_version: int | None, token: str | None):
        assert source_event_id is None
        assert expected_version is None
        assert token is None
        assert "private_notes" not in payload
        assert payload["reminder_rules"] == []
        assert payload["description"] == "Swim practice"
        published.append(payload)
        packed = {"id": "event-published", "version": 1, "title": payload["title"]}
        return Publication("event-published", packed, packed)

    with request_db() as session:
        request = _create(session, child_actor).request
        request_id = request.id
        approved = decide_request_no_commit(
            session,
            actor=parent_actor,
            request=request,
            expected_version=1,
            operation_id="approve-once",
            decision=RequestDecision(decision="approve"),
            publish_event=publish,
            record_notice=lambda req, outcome, event: notices.append((outcome, event and event["id"])),
        )
        session.commit()
        assert approved.request.state == "approved"
        assert approved.request.published_event_id == "event-published"
        assert approved.published_event == {
            "id": "event-published",
            "version": 1,
            "title": "Saturday swim",
        }
        assert len(published) == 1
        assert notices == [("approved", "event-published")]

        replay = decide_request_no_commit(
            session,
            actor=parent_actor,
            request=approved.request,
            expected_version=1,
            operation_id="approve-once",
            decision=RequestDecision(decision="approve"),
            publish_event=publish,
            record_notice=lambda req, outcome, event: notices.append((outcome, None)),
        )
        assert replay.replayed is True
        assert len(published) == 1
        assert notices == [("approved", "event-published")]


def test_conflicting_approval_without_acknowledgement_rolls_back_everything(
    request_db, child_actor, parent_actor
) -> None:
    with request_db() as session:
        request = _create(session, child_actor).request
        request_id = request.id

        def blocked(*_):
            raise ConflictApprovalRequired(
                "Review conflicts.",
                extra={"conflict_token": "signed-current", "conflicts": [{"label": "Busy"}]},
            )

        with pytest.raises(ConflictApprovalRequired):
            decide_request_no_commit(
                session,
                actor=parent_actor,
                request=request,
                expected_version=1,
                operation_id="blocked-approval",
                decision=RequestDecision(decision="approve"),
                publish_event=blocked,
                record_notice=lambda *_: pytest.fail("failed approval notified"),
            )
        session.rollback()

    with request_db() as session:
        request = session.get(CalendarRequest, request_id)
        assert request.state == "pending"
        assert request.version == 1
        assert request.published_event_id is None
        operation = session.scalar(
            select(CalendarRequestOperation).where(
                CalendarRequestOperation.action == "decision",
                CalendarRequestOperation.operation_id == "blocked-approval",
            )
        )
        assert operation is None


def test_promotion_guards_source_revision_and_decline_preserves_source(
    request_db, child_actor, parent_actor
) -> None:
    with request_db() as session:
        created = create_request_no_commit(
            session,
            actor=child_actor,
            operation_id="promote-create",
            kind="promote_event",
            proposal=_proposal(),
            requester_note=None,
            source_event_id="personal-event",
            source_event_version=7,
            expires_at=REQUEST_EXPIRY,
        )
        session.commit()

        with pytest.raises(StaleRequestVersion):
            decide_request_no_commit(
                session,
                actor=parent_actor,
                request=created.request,
                expected_version=1,
                operation_id="promote-stale-source",
                decision=RequestDecision(
                    decision="approve",
                    source_event_expected_version=6,
                    conflict_acknowledgement_token="ok",
                ),
                publish_event=lambda *_: pytest.fail("stale promotion published"),
                record_notice=lambda *_: pytest.fail("stale promotion notified"),
            )
        session.rollback()

        request = session.get(CalendarRequest, created.request.id)
        declined = decide_request_no_commit(
            session,
            actor=parent_actor,
            request=request,
            expected_version=1,
            operation_id="promote-decline",
            decision=RequestDecision(decision="decline", decision_note="Not this week"),
            publish_event=lambda *_: pytest.fail("decline mutated source event"),
            record_notice=lambda *_: None,
        )
        session.commit()
        assert declined.request.state == "declined"
        assert declined.request.published_event_id is None


def test_withdraw_is_requester_only_and_stale_revision_fails(
    request_db, child_actor, parent_actor
) -> None:
    with request_db() as session:
        request = _create(session, child_actor).request
        with pytest.raises(RequestNotFound):
            withdraw_request_no_commit(
                session,
                actor=parent_actor,
                request=request,
                expected_version=1,
                operation_id="parent-withdraw",
                record_notice=lambda *_: None,
            )
        with pytest.raises(StaleRequestVersion):
            withdraw_request_no_commit(
                session,
                actor=child_actor,
                request=request,
                expected_version=0,
                operation_id="stale-withdraw",
                record_notice=lambda *_: None,
            )


def test_sqlite_competing_decisions_have_one_winner(request_db, child_actor, parent_actor) -> None:
    with request_db() as session:
        request_id = _create(session, child_actor).request.id

    barrier = Barrier(2)

    def decide(operation_id: str, decision: str) -> str:
        with request_db() as session:
            request = session.get(CalendarRequest, request_id)
            barrier.wait(timeout=5)
            try:
                result = decide_request_no_commit(
                    session,
                    actor=parent_actor,
                    request=request,
                    expected_version=1,
                    operation_id=operation_id,
                    decision=RequestDecision(decision=decision),
                    publish_event=lambda *_: pytest.fail("non-approval decision published"),
                    record_notice=lambda *_: None,
                )
                session.commit()
                return result.request.state
            except StaleRequestVersion:
                session.rollback()
                return "stale"

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda item: decide(*item), (("race-decline", "decline"), ("race-change", "suggest_change"))))

    assert sorted(outcomes) in (["changes_requested", "stale"], ["declined", "stale"])
    with request_db() as session:
        request = session.get(CalendarRequest, request_id)
        assert request.version == 2
        assert request.state in {"declined", "changes_requested"}
        completed = session.scalars(
            select(CalendarRequestOperation).where(
                CalendarRequestOperation.request_id == request_id,
                CalendarRequestOperation.action == "decision",
                CalendarRequestOperation.completed_at.is_not(None),
            )
        ).all()
        assert len(completed) == 1


def test_parent_queue_and_child_queue_are_privacy_scoped(request_db, child_actor, parent_actor) -> None:
    with request_db() as session:
        own = _create(session, child_actor).request
        other_household_actor = RequestActor(2, 20, "CHILD", "member-other", "Other", "#000")
        _create(session, other_household_actor, operation_id="other-home")

        parent_page = list_requests(session, actor=parent_actor, state="pending", limit=100)
        assert [item.id for item in parent_page.items] == [own.id]
        sibling_page = list_requests(
            session,
            actor=RequestActor(1, 13, "CHILD", "member-sibling", "Sibling", "#fff"),
            state="pending",
            limit=100,
        )
        assert sibling_page.items == []


def test_due_request_expires_once_and_records_one_notice(request_db, child_actor) -> None:
    notices: list[str] = []
    with request_db() as session:
        request = _create(session, child_actor).request
        before_cutoff = expire_due_requests_no_commit(
            session,
            household_id=child_actor.household_id,
            now=REQUEST_EXPIRY - timedelta(microseconds=1),
            record_notice=lambda row, outcome, event: notices.append(outcome),
        )
        assert before_cutoff == []
        assert request.state == "pending" and request.version == 1
        assert notices == []

        expired = expire_due_requests_no_commit(
            session,
            household_id=child_actor.household_id,
            now=REQUEST_EXPIRY,
            record_notice=lambda row, outcome, event: notices.append(outcome),
        )
        session.commit()
        assert [row.id for row in expired] == [request.id]
        assert request.state == "expired" and request.version == 2
        assert notices == ["expired"]

        again = expire_due_requests_no_commit(
            session,
            household_id=child_actor.household_id,
            now=REQUEST_EXPIRY + timedelta(microseconds=1),
            record_notice=lambda row, outcome, event: notices.append(outcome),
        )
        assert again == []
        assert notices == ["expired"]
