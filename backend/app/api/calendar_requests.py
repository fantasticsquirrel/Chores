from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_module_manage, require_module_view
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.calendar_requests import (
    CreateCalendarRequest,
    DecideCalendarRequest,
    UpdateCalendarRequest,
    WithdrawCalendarRequest,
)
from app.services.calendar.access import CalendarError, actor_member
from app.services.calendar.alerts import record_request_outcome
from app.services.calendar.requests import (
    CalendarRequestError,
    RequestActor,
    RequestDecision,
    RequestMutation,
    create_request_no_commit,
    decide_request_no_commit,
    expire_due_requests_no_commit,
    get_request_for_actor,
    list_requests,
    pack_request,
    revise_request_no_commit,
    withdraw_request_no_commit,
)
from app.services.calendar.requests_publication import (
    publish_approved_request,
    validate_request_members,
    validate_request_source,
    validate_request_source_for_approval,
    validate_request_target,
)
from app.services.calendar.requests_validation import proposal_start_at
from app.services.modules import ModuleService


router = APIRouter(tags=["calendar"])
_ROLES = (UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD)
_view = require_module_view("calendar", *_ROLES)
_manage = require_module_manage("calendar", *_ROLES)
_parent_manage = require_module_manage(
    "calendar", UserRole.PARENT_ADMIN, UserRole.PARENT
)
_module_service = ModuleService()


def request_actor(session: Session, user: User) -> RequestActor:
    member = actor_member(session, user)
    return RequestActor(
        household_id=user.household_id,
        user_id=user.id,
        role=user.role.value,
        member_id=member.id,
        display_name=member.display_name,
        accent=member.accent,
        can_manage=_module_service.can_access_module(
            session, user, "calendar", manage=True
        ),
    )


def request_error(session: Session, error: CalendarRequestError | CalendarError) -> JSONResponse:
    session.rollback()
    if isinstance(error, CalendarError):
        code, message, status_code, extra = (
            error.code,
            error.message,
            error.status_code,
            error.extra or {},
        )
    else:
        code, message, status_code, extra = (
            error.code,
            error.message,
            error.status_code,
            dict(error.extra),
        )
        if error.current_version is not None:
            extra["current_version"] = error.current_version
    return JSONResponse(
        status_code=status_code,
        content={"error": {"code": code, "message": message, **extra}},
        headers={"Cache-Control": "private, no-store"},
    )


def notice_recorder(session: Session, user: User):
    def record(request, outcome: str, event) -> None:
        record_request_outcome(
            session,
            household_id=user.household_id,
            actor=user,
            request=request,
            outcome=outcome,
            published_event=event,
        )

    return record


def expire_requests(session: Session, user: User) -> None:
    expire_due_requests_no_commit(
        session,
        household_id=user.household_id,
        now=datetime.now(UTC),
        record_notice=notice_recorder(session, user),
    )


def mutation_body(
    session: Session, actor: RequestActor, mutation: RequestMutation
) -> dict:
    result = {"request": pack_request(session, request=mutation.request, actor=actor)}
    if mutation.published_event is not None:
        result["published_event"] = mutation.published_event
    return {
        "result": result,
        "operation_id": mutation.operation_id,
        "replayed": mutation.replayed,
        "affected_dates": mutation.affected_dates,
    }


@router.get("/requests")
def requests_list(
    response: Response,
    state_filter: Annotated[
        Literal["pending", "approved", "declined", "withdrawn", "changes_requested", "expired"] | None,
        Query(alias="state"),
    ] = None,
    cursor: str | None = Query(default=None, max_length=36),
    limit: int = Query(default=100, ge=1, le=500),
    user: User = Depends(_view),
    session: Session = Depends(get_db_session),
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        actor = request_actor(session, user)
        expire_requests(session, user)
        page = list_requests(
            session, actor=actor, state=state_filter, cursor=cursor, limit=limit
        )
        body = {
            "items": [pack_request(session, request=item, actor=actor) for item in page.items],
            "next_cursor": page.next_cursor,
        }
        session.commit()
        return body
    except (CalendarRequestError, CalendarError) as error:
        return request_error(session, error)


@router.get("/requests/{request_id}")
def request_detail(
    request_id: str,
    response: Response,
    user: User = Depends(_view),
    session: Session = Depends(get_db_session),
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        actor = request_actor(session, user)
        expire_requests(session, user)
        request = get_request_for_actor(
            session, actor=actor, request_id=request_id
        )
        body = {"request": pack_request(session, request=request, actor=actor)}
        session.commit()
        return body
    except (CalendarRequestError, CalendarError) as error:
        return request_error(session, error)


@router.post("/requests", status_code=status.HTTP_201_CREATED)
def request_create(
    payload: CreateCalendarRequest,
    response: Response,
    user: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        actor = request_actor(session, user)
        proposal = payload.proposal.model_dump(mode="json")
        validate_request_members(session, user, proposal)
        source = validate_request_source(
            session,
            user,
            kind=payload.kind,
            source_event_id=payload.source_event_id,
            source_event_version=payload.source_event_version,
        )
        validate_request_target(
            source=source,
            recurrence_scope=payload.recurrence_scope,
            original_occurrence_key=payload.original_occurrence_key,
        )
        expires_at = proposal_start_at(proposal)
        mutation = create_request_no_commit(
            session,
            actor=actor,
            operation_id=payload.operation_id,
            kind=payload.kind,
            proposal=proposal,
            requester_note=payload.requester_note,
            expires_at=expires_at,
            source_event_id=payload.source_event_id,
            source_event_version=payload.source_event_version,
            original_occurrence_key=payload.original_occurrence_key,
            recurrence_scope=payload.recurrence_scope,
            record_notice=notice_recorder(session, user),
        )
        body = mutation_body(session, actor, mutation)
        session.commit()
        return body
    except (CalendarRequestError, CalendarError) as error:
        return request_error(session, error)


@router.patch("/requests/{request_id}")
def request_revise(
    request_id: str,
    payload: UpdateCalendarRequest,
    response: Response,
    user: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        actor = request_actor(session, user)
        expire_requests(session, user)
        request = get_request_for_actor(session, actor=actor, request_id=request_id)
        proposal = payload.proposal.model_dump(mode="json")
        validate_request_members(session, user, proposal)
        validate_request_source(
            session,
            user,
            kind=request.kind,
            source_event_id=request.source_event_id,
            source_event_version=request.source_event_version,
        )
        mutation = revise_request_no_commit(
            session,
            actor=actor,
            request=request,
            expected_version=payload.expected_version,
            operation_id=payload.operation_id,
            proposal=proposal,
            requester_note=payload.requester_note,
            record_notice=notice_recorder(session, user),
        )
        body = mutation_body(session, actor, mutation)
        session.commit()
        return body
    except (CalendarRequestError, CalendarError) as error:
        return request_error(session, error)


@router.post("/requests/{request_id}/withdraw")
def request_withdraw(
    request_id: str,
    payload: WithdrawCalendarRequest,
    response: Response,
    user: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        actor = request_actor(session, user)
        expire_requests(session, user)
        request = get_request_for_actor(session, actor=actor, request_id=request_id)
        mutation = withdraw_request_no_commit(
            session,
            actor=actor,
            request=request,
            expected_version=payload.expected_version,
            operation_id=payload.operation_id,
            record_notice=notice_recorder(session, user),
        )
        body = mutation_body(session, actor, mutation)
        session.commit()
        return body
    except (CalendarRequestError, CalendarError) as error:
        return request_error(session, error)


@router.post("/requests/{request_id}/decision")
def request_decision(
    request_id: str,
    payload: DecideCalendarRequest,
    response: Response,
    user: User = Depends(_parent_manage),
    session: Session = Depends(get_db_session),
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        actor = request_actor(session, user)
        expire_requests(session, user)
        request = get_request_for_actor(session, actor=actor, request_id=request_id)
        event_payload = (
            payload.published_event.model_dump(mode="json")
            if payload.published_event is not None
            else None
        )

        def publisher(event_data, source_id, source_version, conflict_token):
            validate_request_source_for_approval(
                session,
                user,
                requester_user_id=request.requester_user_id,
                requester_member_id=request.requester_member_id,
                kind=request.kind,
                source_event_id=source_id,
                source_event_version=source_version,
            )
            return publish_approved_request(
                session,
                actor=user,
                kind=request.kind,
                recurrence_scope=request.recurrence_scope,
                original_occurrence_key=request.original_occurrence_key,
                event_data=event_data,
                source_event_id=source_id,
                source_expected_version=source_version,
                conflict_token=conflict_token,
            )

        mutation = decide_request_no_commit(
            session,
            actor=actor,
            request=request,
            expected_version=payload.expected_version,
            operation_id=payload.operation_id,
            decision=RequestDecision(
                decision=payload.decision,
                source_event_expected_version=payload.source_event_expected_version,
                published_event=event_payload,
                decision_note=payload.decision_note,
                conflict_acknowledgement_token=payload.conflict_acknowledgement_token,
            ),
            publish_event=publisher,
            record_notice=notice_recorder(session, user),
        )
        body = mutation_body(session, actor, mutation)
        session.commit()
        return body
    except (CalendarRequestError, CalendarError) as error:
        return request_error(session, error)
