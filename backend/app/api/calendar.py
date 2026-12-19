from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.api.calendar_layers import router as layers_router
from app.api.calendar_schedule import router as schedule_router
from app.api.calendar_alerts import router as alerts_router
from app.api.calendar_display import router as display_router
from app.api.calendar_ics import router as ics_router
from app.api.calendar_requests import router as requests_router
from app.api.calendar_lifecycle import router as lifecycle_router
from app.api.calendar_api_support import claim_operation, complete_operation, parse_zone
from app.api.dependencies import get_db_session, require_module_manage, require_module_view
from app.models.enums import UserRole
from app.models.identity import User
from app.modules import MODULE_CALENDAR
from app.schemas.calendar import (
    CreateViewRequest,
    CreateResourceRequest,
    DeleteResourceRequest,
    DeleteViewRequest,
    UpdateViewRequest,
    UpdateResourceRequest,
)
from app.schemas.calendar_private_reads import (
    CalendarRangePrivateReadRequest,
    CalendarSearchPrivateReadRequest,
)
from app.services.calendar.access import (
    calendar_module_access,
    fail,
    pack_event,
    require_event_view,
)
from app.services.calendar.members import member_picker
from app.services.calendar.read import (
    find_event_occurrence,
    get_event_for_household,
    pack_occurrence,
    read_authorized_range,
)
from app.services.calendar.views import (
    create_view_no_commit,
    delete_view_no_commit,
    list_views,
    pack_view,
    update_view_no_commit,
)
from app.services.calendar.resources import (
    create_resource_no_commit,
    delete_resource_no_commit,
    list_resources,
    pack_resource,
    update_resource_no_commit,
)
router = APIRouter(prefix="/calendar", tags=["calendar"])
router.include_router(layers_router)
router.include_router(schedule_router)
router.include_router(alerts_router)
router.include_router(display_router)
router.include_router(ics_router)
router.include_router(requests_router)
router.include_router(lifecycle_router)
_ROLES = (UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD)
_view = require_module_view(MODULE_CALENDAR, *_ROLES)
_manage = require_module_manage(MODULE_CALENDAR, *_ROLES)
def _range_instants(start: date, end: date, timezone: str) -> tuple[datetime, datetime]:
    if end <= start or end - start > timedelta(days=62):
        fail("range_too_large", "Calendar ranges may span at most 62 days.", 422)
    zone = parse_zone(timezone)
    return (
        datetime.combine(start, datetime.min.time(), zone).astimezone(UTC),
        datetime.combine(end, datetime.min.time(), zone).astimezone(UTC),
    )


def _read_calendar_range(
    request: CalendarRangePrivateReadRequest,
    *,
    actor: User,
    session: Session,
) -> dict:
    start_utc, end_utc = _range_instants(
        request.start, request.end, request.timezone
    )
    result = read_authorized_range(
        session,
        identity=actor,
        range_start=start_utc,
        range_end=end_utc,
        person_ids=request.member_id,
        resource_ids=request.resource_id,
        member_match=request.member_match,
        include_visible_to=request.include_visible_to,
        layers=request.layer,
        scopes=request.scope,
        tags=request.tag,
        statuses=request.status,
        busy_modes=request.busy_mode,
        conflict=request.conflict,
        location_query=request.location_query,
        homeschool_only=request.homeschool_only,
        cursor=request.cursor,
        limit=request.limit,
    )
    complete = result["next_cursor"] is None
    return {
        **result,
        "source_summaries": [
            {
                "layer": "events",
                "status": "complete" if complete else "partial",
                "count": len(result["occurrences"]),
            }
        ],
        "coverage": {
            "start": request.start.isoformat(),
            "end": request.end.isoformat(),
            "timezone": request.timezone,
            "complete": complete,
        },
    }


def _read_calendar_search(
    request: CalendarSearchPrivateReadRequest,
    *,
    actor: User,
    session: Session,
) -> dict:
    zone = parse_zone(request.timezone)
    local_start = request.start or datetime.now(zone).date() - timedelta(days=31)
    local_end = request.end or local_start + timedelta(days=62)
    start_utc, end_utc = _range_instants(local_start, local_end, request.timezone)
    result = read_authorized_range(
        session,
        identity=actor,
        range_start=start_utc,
        range_end=end_utc,
        person_ids=request.member_id,
        resource_ids=request.resource_id,
        member_match=request.member_match,
        include_visible_to=request.include_visible_to,
        layers=request.layer,
        scopes=request.scope,
        tags=request.tag,
        statuses=request.status,
        busy_modes=request.busy_mode,
        conflict=request.conflict,
        location_query=request.location_query,
        homeschool_only=request.homeschool_only,
        query=request.q,
        cursor=request.cursor,
        limit=request.limit,
    )
    return {"items": result["occurrences"], "next_cursor": result["next_cursor"]}
@router.get("/members")
def members(
    actor: User = Depends(_view), session: Session = Depends(get_db_session)
) -> dict:
    result = member_picker(session, actor=actor)
    session.commit()  # Persist stable opaque member identities created by sync.
    return result


@router.get("/range")
def calendar_range(
    start: date,
    end: date,
    timezone: str,
    member_id: Annotated[list[str] | None, Query()] = None,
    resource_id: Annotated[list[str] | None, Query()] = None,
    member_match: Literal["any", "together", "only"] = "any",
    include_visible_to: bool = False,
    layer: Annotated[list[Literal["events", "chores", "attendance", "birthdays"]] | None, Query()] = None,
    scope: Annotated[list[Literal["personal", "family", "selected"]] | None, Query()] = None,
    tag: Annotated[list[str] | None, Query()] = None,
    status_filter: Annotated[
        list[Literal["confirmed", "tentative", "cancelled", "deleted"]] | None,
        Query(alias="status"),
    ] = None,
    busy_mode: Annotated[list[Literal["busy", "free", "tentative"]] | None, Query()] = None,
    conflict: bool | None = None,
    location_query: str | None = Query(default=None, max_length=200),
    homeschool_only: bool = False,
    show_completed_chores: bool = False,
    cursor: str | None = Query(default=None, max_length=1000),
    limit: int = Query(default=500, ge=1, le=500),
    actor: User = Depends(_view),
    session: Session = Depends(get_db_session),
) -> dict:
    request = CalendarRangePrivateReadRequest.model_construct(
        start=start,
        end=end,
        timezone=timezone,
        member_id=member_id,
        resource_id=resource_id,
        member_match=member_match,
        include_visible_to=include_visible_to,
        layer=layer,
        scope=scope,
        tag=tag,
        status=status_filter,
        busy_mode=busy_mode,
        conflict=conflict,
        location_query=location_query,
        homeschool_only=homeschool_only,
        show_completed_chores=show_completed_chores,
        cursor=cursor,
        limit=limit,
    )
    return _read_calendar_range(request, actor=actor, session=session)


@router.post("/range")
def calendar_range_private(
    request: CalendarRangePrivateReadRequest,
    actor: User = Depends(_view),
    session: Session = Depends(get_db_session),
) -> dict:
    return _read_calendar_range(request, actor=actor, session=session)


@router.get("/search")
def search(
    q: str = Query(min_length=1, max_length=200),
    timezone: str = "UTC",
    start: date | None = None,
    end: date | None = None,
    member_id: Annotated[list[str] | None, Query()] = None,
    resource_id: Annotated[list[str] | None, Query()] = None,
    member_match: Literal["any", "together", "only"] = "any",
    include_visible_to: bool = False,
    layer: Annotated[list[Literal["events", "chores", "attendance", "birthdays"]] | None, Query()] = None,
    scope: Annotated[list[Literal["personal", "family", "selected"]] | None, Query()] = None,
    tag: Annotated[list[str] | None, Query()] = None,
    status_filter: Annotated[
        list[Literal["confirmed", "tentative", "cancelled", "deleted"]] | None,
        Query(alias="status"),
    ] = None,
    busy_mode: Annotated[list[Literal["busy", "free", "tentative"]] | None, Query()] = None,
    conflict: bool | None = None,
    location_query: str | None = Query(default=None, max_length=200),
    homeschool_only: bool = False,
    show_completed_chores: bool = False,
    cursor: str | None = Query(default=None, max_length=1000),
    limit: int = Query(default=100, ge=1, le=500),
    actor: User = Depends(_view),
    session: Session = Depends(get_db_session),
) -> dict:
    request = CalendarSearchPrivateReadRequest.model_construct(
        q=q,
        timezone=timezone,
        start=start,
        end=end,
        member_id=member_id,
        resource_id=resource_id,
        member_match=member_match,
        include_visible_to=include_visible_to,
        layer=layer,
        scope=scope,
        tag=tag,
        status=status_filter,
        busy_mode=busy_mode,
        conflict=conflict,
        location_query=location_query,
        homeschool_only=homeschool_only,
        show_completed_chores=show_completed_chores,
        cursor=cursor,
        limit=limit,
    )
    return _read_calendar_search(request, actor=actor, session=session)


@router.post("/search")
def search_private(
    request: CalendarSearchPrivateReadRequest,
    actor: User = Depends(_view),
    session: Session = Depends(get_db_session),
) -> dict:
    return _read_calendar_search(request, actor=actor, session=session)


@router.get("/events/{event_id}")
def event_detail(
    event_id: str,
    original_occurrence_key: str | None = None,
    actor: User = Depends(_view),
    session: Session = Depends(get_db_session),
) -> dict:
    event = get_event_for_household(session, household_id=actor.household_id, event_id=event_id)
    if original_occurrence_key is None:
        if event.recurrence_json is None:
            require_event_view(
                session,
                event=event,
                actor=actor,
                occurrence_start=event.start_utc.replace(
                    tzinfo=event.start_utc.tzinfo or UTC
                ),
            )
        return {"event": pack_event(session, event=event, actor=actor)}
    occurrence = find_event_occurrence(
        session, event=event, original_occurrence_key=original_occurrence_key
    )
    require_event_view(
        session, event=event, actor=actor, occurrence_start=occurrence.start_utc
    )
    effective = (
        event
        if occurrence.effective_event_id == event.id
        else get_event_for_household(
            session,
            household_id=actor.household_id,
            event_id=occurrence.effective_event_id,
        )
    )
    packed_event = pack_event(
        session,
        event=effective,
        actor=actor,
        original_occurrence_key=original_occurrence_key,
        response_event_id=event.id,
    )
    if effective.id != event.id:
        packed_event.update(
            {
                "id": event.id,
                "version": event.version,
                "created_by_member_id": event.created_by_member_id,
                "recurrence": pack_event(
                    session, event=event, actor=actor, include_private=False
                )["recurrence"],
            }
        )
    return {
        "event": packed_event,
        "occurrence": pack_occurrence(
            session, event=event, occurrence=occurrence, actor=actor
        ),
    }


@router.get("/views")
def saved_views(actor: User = Depends(_view), session: Session = Depends(get_db_session)) -> dict:
    return {"items": [pack_view(row) for row in list_views(session, identity=actor)]}


@router.post("/views", status_code=status.HTTP_201_CREATED)
def create_saved_view(payload: CreateViewRequest, actor: User = Depends(_manage), session: Session = Depends(get_db_session)) -> dict:
    claim = claim_operation(session, actor, "view.create", payload.operation_id, payload)
    if claim.replayed:
        return {**claim.response, "replayed": True}
    row = create_view_no_commit(session, identity=actor, payload=payload)
    body = {"result": pack_view(row), "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return complete_operation(session, claim, body, 201)


@router.patch("/views/{view_id}")
def update_saved_view(view_id: str, payload: UpdateViewRequest, actor: User = Depends(_manage), session: Session = Depends(get_db_session)) -> dict:
    claim = claim_operation(
        session, actor, "view.update", payload.operation_id, payload, resource_id=view_id
    )
    if claim.replayed:
        return {**claim.response, "replayed": True}
    row = update_view_no_commit(session, identity=actor, view_id=view_id, payload=payload)
    body = {"result": pack_view(row), "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return complete_operation(session, claim, body)


@router.get("/resources")
def resources(actor: User = Depends(_view), session: Session = Depends(get_db_session)) -> dict:
    _, can_manage = calendar_module_access(session, actor)
    return {
        "items": [
            pack_resource(row, can_manage=can_manage)
            for row in list_resources(session, identity=actor)
        ]
    }


@router.post("/resources", status_code=status.HTTP_201_CREATED)
def create_resource(payload: CreateResourceRequest, actor: User = Depends(_manage), session: Session = Depends(get_db_session)) -> dict:
    claim = claim_operation(session, actor, "resource.create", payload.operation_id, payload)
    if claim.replayed:
        return {**claim.response, "replayed": True}
    row = create_resource_no_commit(session, identity=actor, payload=payload)
    body = {"result": pack_resource(row, can_manage=True), "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return complete_operation(session, claim, body, 201)


@router.patch("/resources/{resource_id}")
def update_resource(resource_id: str, payload: UpdateResourceRequest, actor: User = Depends(_manage), session: Session = Depends(get_db_session)) -> dict:
    claim = claim_operation(
        session,
        actor,
        "resource.update",
        payload.operation_id,
        payload,
        resource_id=resource_id,
    )
    if claim.replayed:
        return {**claim.response, "replayed": True}
    row = update_resource_no_commit(session, identity=actor, resource_id=resource_id, payload=payload)
    body = {"result": pack_resource(row, can_manage=True), "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return complete_operation(session, claim, body)


@router.delete("/resources/{resource_id}")
def delete_resource(resource_id: str, payload: DeleteResourceRequest, actor: User = Depends(_manage), session: Session = Depends(get_db_session)) -> dict:
    claim = claim_operation(
        session,
        actor,
        "resource.delete",
        payload.operation_id,
        payload,
        resource_id=resource_id,
    )
    if claim.replayed:
        return {**claim.response, "replayed": True}
    row = delete_resource_no_commit(session, identity=actor, resource_id=resource_id, expected_version=payload.expected_version)
    body = {"result": {"id": row.id}, "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return complete_operation(session, claim, body)


@router.delete("/views/{view_id}")
def delete_saved_view(view_id: str, payload: DeleteViewRequest, actor: User = Depends(_manage), session: Session = Depends(get_db_session)) -> dict:
    claim = claim_operation(
        session, actor, "view.delete", payload.operation_id, payload, resource_id=view_id
    )
    if claim.replayed:
        return {**claim.response, "replayed": True}
    deleted_id = delete_view_no_commit(session, identity=actor, view_id=view_id, expected_version=payload.expected_version)
    body = {"result": {"id": deleted_id}, "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return complete_operation(session, claim, body)
