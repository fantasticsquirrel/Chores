from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.calendar_requests import CalendarRequest, CalendarRequestOperation, CalendarRequestRevision
from app.services.calendar.requests_types import (
    OperationInProgress,
    OperationReused,
    RequestActor,
    RequestMutation,
    RequestNotFound,
)
from app.services.calendar.requests_validation import affected_dates, canonical_request_hash


def authorize_request_view(request: CalendarRequest, actor: RequestActor) -> None:
    if request.household_id != actor.household_id:
        raise RequestNotFound("Request not found.")
    if actor.is_parent or request.requester_member_id == actor.member_id:
        return
    raise RequestNotFound("Request not found.")


def authorize_requester(request: CalendarRequest, actor: RequestActor) -> None:
    authorize_request_view(request, actor)
    if request.requester_user_id != actor.user_id or request.requester_member_id != actor.member_id:
        raise RequestNotFound("Request not found.")


def claim_request_operation(
    session: Session,
    *,
    actor: RequestActor,
    action: str,
    operation_id: str,
    payload: dict[str, Any],
    request: CalendarRequest | None = None,
) -> tuple[CalendarRequestOperation, bool]:
    if not operation_id or len(operation_id) > 128:
        raise OperationReused("operation_id is invalid.")
    digest = canonical_request_hash(payload)
    query = select(CalendarRequestOperation).where(
        CalendarRequestOperation.household_id == actor.household_id,
        CalendarRequestOperation.actor_user_id == actor.user_id,
        CalendarRequestOperation.action == action,
        CalendarRequestOperation.operation_id == operation_id,
    )
    connection = session.connection()
    sqlite = connection.dialect.name == "sqlite"
    if sqlite and not connection.connection.driver_connection.in_transaction:
        # A SAVEPOINT can become SQLite's outer transaction and survive a later
        # Session rollback. Start the real write transaction first; this also
        # serializes the short compare-and-swap decision window without relying
        # on unsupported row locks.
        connection.exec_driver_sql("BEGIN IMMEDIATE")
    existing = session.scalar(query)
    if existing is not None:
        return validate_existing_operation(existing, digest)
    operation = CalendarRequestOperation(
        household_id=actor.household_id,
        actor_user_id=actor.user_id,
        action=action,
        operation_id=operation_id,
        request_hash=digest,
        request_id=request.id if request is not None else None,
    )
    if sqlite:
        session.add(operation)
        session.flush()
        return operation, False
    try:
        with session.begin_nested():
            session.add(operation)
            session.flush()
    except IntegrityError:
        existing = session.scalar(query)
        if existing is None:
            raise
        return validate_existing_operation(existing, digest)
    return operation, False


def validate_existing_operation(
    operation: CalendarRequestOperation, request_hash: str
) -> tuple[CalendarRequestOperation, bool]:
    if operation.request_hash != request_hash:
        raise OperationReused("operation_id was already used with different input.")
    if operation.completed_at is None:
        raise OperationInProgress("An identical operation is still in progress.")
    return operation, True


def finish_request_operation(
    session: Session,
    operation: CalendarRequestOperation,
    *,
    request: CalendarRequest,
    published_event: dict[str, Any] | None = None,
) -> None:
    operation.request_id = request.id
    operation.response_json = {"request_id": request.id, "published_event": published_event}
    operation.completed_at = datetime.now(UTC)
    session.flush()


def replayed_request_mutation(
    session: Session,
    *,
    actor: RequestActor,
    operation: CalendarRequestOperation,
) -> RequestMutation:
    if operation.request_id is None:
        raise OperationInProgress("Completed operation has no result.")
    request = session.get(CalendarRequest, operation.request_id)
    if request is None:
        raise RequestNotFound("Request not found.")
    authorize_request_view(request, actor)
    response = operation.response_json or {}
    return RequestMutation(
        request=request,
        operation_id=operation.operation_id,
        replayed=True,
        affected_dates=affected_dates(request.proposal),
        published_event=response.get("published_event"),
    )


def add_request_revision(
    session: Session, request: CalendarRequest, actor: RequestActor
) -> None:
    session.add(
        CalendarRequestRevision(
            request_id=request.id,
            household_id=request.household_id,
            version=request.version,
            proposal=request.proposal,
            requester_note=request.requester_note,
            submitted_by_user_id=actor.user_id,
        )
    )
