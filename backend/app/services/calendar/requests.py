from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Select, and_, or_, select, update
from sqlalchemy.orm import Session

from app.models.calendar_requests import CalendarRequest, REQUEST_KINDS, REQUEST_STATES
from app.services.calendar.requests_operations import (
    add_request_revision,
    authorize_request_view,
    authorize_requester,
    claim_request_operation,
    finish_request_operation,
    replayed_request_mutation,
)
from app.services.calendar.requests_types import (
    CalendarRequestError,
    ConflictApprovalRequired,
    ConflictChanged,
    OperationInProgress,
    OperationReused,
    Publication,
    PublishEvent,
    RecordNotice,
    RequestActor,
    RequestDecision,
    RequestForbidden,
    RequestMutation,
    RequestNotFound,
    RequestPage,
    StaleRequestVersion,
)
from app.services.calendar.requests_validation import (
    affected_dates,
    instant,
    normalize_datetime,
    normalize_note,
    normalize_proposal,
    proposal_start_at,
    published_event_write,
)


def create_request_no_commit(
    session: Session,
    *,
    actor: RequestActor,
    operation_id: str,
    kind: str,
    proposal: dict[str, Any],
    requester_note: str | None,
    expires_at: datetime,
    source_event_id: str | None = None,
    source_event_version: int | None = None,
    original_occurrence_key: str | None = None,
    recurrence_scope: str | None = None,
    record_notice: RecordNotice | None = None,
) -> RequestMutation:
    if not actor.can_manage:
        raise RequestForbidden("Calendar management access is required.")
    if kind not in REQUEST_KINDS:
        raise CalendarRequestError("Request kind is invalid.")
    source_pair_absent = source_event_id is None and source_event_version is None
    if (kind == "new_event") != source_pair_absent:
        raise CalendarRequestError("Source event and version do not match request kind.")
    normalized = normalize_proposal(proposal, actor)
    normalized_note = normalize_note(requester_note, field="Requester note")
    if normalize_datetime(expires_at) <= datetime.now(UTC):
        raise CalendarRequestError("A request must start in the future.")
    payload = {
        "kind": kind,
        "proposal": normalized,
        "requester_note": normalized_note,
        "expires_at": expires_at,
        "source_event_id": source_event_id,
        "source_event_version": source_event_version,
        "original_occurrence_key": original_occurrence_key,
        "recurrence_scope": recurrence_scope,
    }
    operation, replayed = claim_request_operation(
        session, actor=actor, action="create", operation_id=operation_id, payload=payload
    )
    if replayed:
        return replayed_request_mutation(session, actor=actor, operation=operation)
    request = CalendarRequest(
        household_id=actor.household_id,
        requester_user_id=actor.user_id,
        requester_member_id=actor.member_id,
        requester_display_name=actor.display_name,
        requester_accent=actor.accent,
        kind=kind,
        state="pending",
        source_event_id=source_event_id,
        source_event_version=source_event_version,
        original_occurrence_key=original_occurrence_key,
        recurrence_scope=recurrence_scope,
        proposal=normalized,
        proposal_start_at=proposal_start_at(normalized),
        requester_note=normalized_note,
        version=1,
        expires_at=normalize_datetime(expires_at),
    )
    session.add(request)
    session.flush()
    add_request_revision(session, request, actor)
    if record_notice is not None:
        record_notice(request, "created", None)
    finish_request_operation(session, operation, request=request)
    return RequestMutation(request, operation_id, False, affected_dates(normalized))


def revise_request_no_commit(
    session: Session,
    *,
    actor: RequestActor,
    request: CalendarRequest,
    expected_version: int,
    operation_id: str,
    proposal: dict[str, Any],
    requester_note: str | None,
    record_notice: RecordNotice | None = None,
) -> RequestMutation:
    if not actor.can_manage:
        raise RequestForbidden("Calendar management access is required.")
    authorize_requester(request, actor)
    normalized = normalize_proposal(proposal, actor)
    normalized_note = normalize_note(requester_note, field="Requester note")
    payload = {
        "request_id": request.id,
        "expected_version": expected_version,
        "proposal": normalized,
        "requester_note": normalized_note,
    }
    operation, replayed = claim_request_operation(
        session,
        actor=actor,
        action="revise",
        operation_id=operation_id,
        payload=payload,
        request=request,
    )
    if replayed:
        return replayed_request_mutation(session, actor=actor, operation=operation)
    require_current(request, expected_version, "revised")
    result = session.execute(
        update(CalendarRequest)
        .where(
            CalendarRequest.id == request.id,
            CalendarRequest.household_id == actor.household_id,
            CalendarRequest.version == expected_version,
            CalendarRequest.state.in_(("pending", "changes_requested")),
        )
        .values(
            proposal=normalized,
            proposal_start_at=proposal_start_at(normalized),
            requester_note=normalized_note,
            decision_note=None,
            decided_at=None,
            decided_by_user_id=None,
            state="pending",
            version=expected_version + 1,
            updated_at=datetime.now(UTC),
        )
        .execution_options(synchronize_session=False)
    )
    require_winner(session, request, result.rowcount, "revised")
    add_request_revision(session, request, actor)
    if record_notice is not None:
        record_notice(request, "revised", None)
    finish_request_operation(session, operation, request=request)
    return RequestMutation(request, operation_id, False, affected_dates(normalized))


def withdraw_request_no_commit(
    session: Session,
    *,
    actor: RequestActor,
    request: CalendarRequest,
    expected_version: int,
    operation_id: str,
    record_notice: RecordNotice | None = None,
) -> RequestMutation:
    if not actor.can_manage:
        raise RequestForbidden("Calendar management access is required.")
    authorize_requester(request, actor)
    payload = {"request_id": request.id, "expected_version": expected_version}
    operation, replayed = claim_request_operation(
        session,
        actor=actor,
        action="withdraw",
        operation_id=operation_id,
        payload=payload,
        request=request,
    )
    if replayed:
        return replayed_request_mutation(session, actor=actor, operation=operation)
    require_current(request, expected_version, "withdrawn")
    result = session.execute(
        update(CalendarRequest)
        .where(
            CalendarRequest.id == request.id,
            CalendarRequest.version == expected_version,
            CalendarRequest.state == "pending",
        )
        .values(
            state="withdrawn",
            version=expected_version + 1,
            decided_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
        )
        .execution_options(synchronize_session=False)
    )
    require_winner(session, request, result.rowcount, "withdrawn")
    if record_notice is not None:
        record_notice(request, "withdrawn", None)
    finish_request_operation(session, operation, request=request)
    return RequestMutation(request, operation_id, False, affected_dates(request.proposal))


def decide_request_no_commit(
    session: Session,
    *,
    actor: RequestActor,
    request: CalendarRequest,
    expected_version: int,
    operation_id: str,
    decision: RequestDecision,
    publish_event: PublishEvent,
    record_notice: RecordNotice,
) -> RequestMutation:
    authorize_request_view(request, actor)
    if not actor.is_parent or not actor.can_manage:
        raise RequestForbidden("Only a managing parent can decide requests.")
    normalized_note = normalize_note(decision.decision_note, field="Decision note")
    payload = {
        "request_id": request.id,
        "expected_version": expected_version,
        "decision": decision.decision,
        "source_event_expected_version": decision.source_event_expected_version,
        "published_event": decision.published_event,
        "decision_note": normalized_note,
        "conflict_acknowledgement_token": decision.conflict_acknowledgement_token,
    }
    operation, replayed = claim_request_operation(
        session,
        actor=actor,
        action="decision",
        operation_id=operation_id,
        payload=payload,
        request=request,
    )
    if replayed:
        return replayed_request_mutation(session, actor=actor, operation=operation)
    require_current(request, expected_version, "decided", pending_only=True)
    approves = decision.decision in {"approve", "edit_and_approve"}
    if approves and request.kind != "new_event" and (
        decision.source_event_expected_version != request.source_event_version
    ):
        raise StaleRequestVersion(
            "Source event changed before this request could be approved.",
            current_version=request.source_event_version,
        )
    next_state = {
        "approve": "approved",
        "edit_and_approve": "approved",
        "suggest_change": "changes_requested",
        "decline": "declined",
    }[decision.decision]
    now = datetime.now(UTC)
    won = session.execute(
        update(CalendarRequest)
        .where(
            CalendarRequest.id == request.id,
            CalendarRequest.household_id == actor.household_id,
            CalendarRequest.version == expected_version,
            CalendarRequest.state == "pending",
        )
        .values(
            state=next_state,
            version=expected_version + 1,
            decision_note=normalized_note,
            decided_at=now,
            decided_by_user_id=actor.user_id,
            updated_at=now,
        )
        .execution_options(synchronize_session=False)
    )
    require_winner(session, request, won.rowcount, "decided")
    publication: Publication | None = None
    if approves:
        publication = publish_event(
            published_event_write(request, decision),
            request.source_event_id,
            decision.source_event_expected_version if request.kind != "new_event" else None,
            decision.conflict_acknowledgement_token,
        )
        request.published_event_id = publication.event_id
        session.flush()
    record_notice(
        request,
        state_outcome(next_state),
        publication.event_record if publication else None,
    )
    packed = publication.packed_event if publication else None
    finish_request_operation(session, operation, request=request, published_event=packed)
    return RequestMutation(request, operation_id, False, affected_dates(request.proposal), packed)


def require_current(
    request: CalendarRequest,
    expected_version: int,
    action: str,
    *,
    pending_only: bool = False,
) -> None:
    if request.version != expected_version or (pending_only and request.state != "pending"):
        raise StaleRequestVersion(
            f"Request changed before it could be {action}.", current_version=request.version
        )


def require_winner(
    session: Session, request: CalendarRequest, rowcount: int | None, action: str
) -> None:
    if rowcount != 1:
        current = session.scalar(
            select(CalendarRequest.version).where(CalendarRequest.id == request.id)
        )
        raise StaleRequestVersion(
            f"Request changed before it could be {action}.", current_version=current
        )
    session.refresh(request)


def state_outcome(state: str) -> str:
    return {
        "approved": "approved",
        "changes_requested": "changes_requested",
        "declined": "declined",
    }[state]


def pack_request(
    session: Session, *, request: CalendarRequest, actor: RequestActor
) -> dict[str, Any]:
    del session
    authorize_request_view(request, actor)
    actions: list[str] = ["view"]
    owns = request.requester_user_id == actor.user_id
    if actor.can_manage and owns and request.state in {"pending", "changes_requested"}:
        actions.append("revise")
    if actor.can_manage and owns and request.state == "pending":
        actions.append("withdraw")
    if actor.can_manage and actor.is_parent and request.state == "pending":
        actions.append("decide")
    result: dict[str, Any] = {
        "id": request.id,
        "version": request.version,
        "kind": request.kind,
        "state": request.state,
        "requester_member": {
            "id": request.requester_member_id,
            "display_name": request.requester_display_name,
            "accent": request.requester_accent,
        },
        "proposal": {
            key: value
            for key, value in request.proposal.items()
            if value is not None or key not in {"duration_minutes", "public_description"}
        },
        "created_at": instant(request.created_at),
        "updated_at": instant(request.updated_at),
        "expires_at": instant(request.expires_at),
        "allowed_actions": actions,
    }
    optional = {
        "source_event_id": request.source_event_id,
        "source_event_version": request.source_event_version,
        "original_occurrence_key": request.original_occurrence_key,
        "recurrence_scope": request.recurrence_scope,
        "requester_note": request.requester_note,
        "decision_note": request.decision_note,
        "decided_at": instant(request.decided_at) if request.decided_at else None,
        "published_event_id": request.published_event_id,
    }
    result.update({key: value for key, value in optional.items() if value is not None})
    return result


def request_query(actor: RequestActor, state: str | None) -> Select[tuple[CalendarRequest]]:
    query = select(CalendarRequest).where(CalendarRequest.household_id == actor.household_id)
    if not actor.is_parent:
        query = query.where(CalendarRequest.requester_member_id == actor.member_id)
    if state is not None:
        query = query.where(CalendarRequest.state == state)
    return query


def list_requests(
    session: Session,
    *,
    actor: RequestActor,
    state: str | None = None,
    cursor: str | None = None,
    limit: int = 100,
) -> RequestPage:
    if state is not None and state not in REQUEST_STATES:
        raise CalendarRequestError("Request state is invalid.")
    if limit < 1 or limit > 500:
        raise CalendarRequestError("Request limit must be between 1 and 500.")
    query = request_query(actor, state)
    if cursor is not None:
        cursor_row = session.scalar(query.where(CalendarRequest.id == cursor))
        if cursor_row is None:
            raise RequestNotFound("Request page not found.")
        query = query.where(
            or_(
                CalendarRequest.proposal_start_at > cursor_row.proposal_start_at,
                and_(
                    CalendarRequest.proposal_start_at == cursor_row.proposal_start_at,
                    CalendarRequest.id > cursor_row.id,
                ),
            )
        )
    rows = session.scalars(
        query.order_by(CalendarRequest.proposal_start_at, CalendarRequest.id).limit(limit + 1)
    ).all()
    return RequestPage(list(rows[:limit]), rows[limit - 1].id if len(rows) > limit else None)


def get_request_for_actor(
    session: Session, *, actor: RequestActor, request_id: str
) -> CalendarRequest:
    request = session.get(CalendarRequest, request_id)
    if request is None:
        raise RequestNotFound("Request not found.")
    authorize_request_view(request, actor)
    return request


def expire_due_requests_no_commit(
    session: Session,
    *,
    household_id: int,
    now: datetime,
    record_notice: RecordNotice,
) -> list[CalendarRequest]:
    due = session.scalars(
        select(CalendarRequest).where(
            CalendarRequest.household_id == household_id,
            CalendarRequest.state == "pending",
            CalendarRequest.expires_at <= normalize_datetime(now),
        )
    ).all()
    expired: list[CalendarRequest] = []
    for request in due:
        won = session.execute(
            update(CalendarRequest)
            .where(
                CalendarRequest.id == request.id,
                CalendarRequest.version == request.version,
                CalendarRequest.state == "pending",
            )
            .values(
                state="expired",
                version=request.version + 1,
                decided_at=normalize_datetime(now),
                updated_at=normalize_datetime(now),
            )
            .execution_options(synchronize_session=False)
        )
        if won.rowcount != 1:
            continue
        session.refresh(request)
        record_notice(request, "expired", None)
        expired.append(request)
    return expired


__all__ = [
    "CalendarRequestError", "ConflictApprovalRequired", "ConflictChanged",
    "OperationInProgress", "OperationReused", "Publication", "RequestActor",
    "RequestDecision", "RequestForbidden", "RequestMutation", "RequestNotFound",
    "RequestPage", "StaleRequestVersion", "create_request_no_commit",
    "decide_request_no_commit", "expire_due_requests_no_commit",
    "get_request_for_actor", "list_requests", "pack_request",
    "revise_request_no_commit", "withdraw_request_no_commit",
]
