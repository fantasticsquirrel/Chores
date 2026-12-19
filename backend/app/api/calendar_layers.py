from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_module_view
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.calendar_layers import CalendarLayersResponse, LayerName
from app.services.calendar.layers import project_layers


router = APIRouter(tags=["calendar"])
_calendar_view = require_module_view(
    "calendar", UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD
)


@router.get("/layers", response_model=CalendarLayersResponse)
def get_calendar_layers(
    response: Response,
    start: date,
    end: date,
    timezone: Annotated[str, Query(min_length=1, max_length=64)],
    layer: Annotated[list[LayerName], Query(min_length=1, max_length=3)],
    member_id: Annotated[list[str] | None, Query(max_length=24)] = None,
    member_match: Literal["any", "together", "only"] = "any",
    include_completed_chores: bool = False,
    cursor: Annotated[str | None, Query(max_length=500)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 500,
    actor: User = Depends(_calendar_view),
    session: Session = Depends(get_db_session),
) -> CalendarLayersResponse:
    response.headers["Cache-Control"] = "private, no-store"
    return project_layers(
        session,
        actor=actor,
        start=start,
        end=end,
        timezone=timezone,
        member_ids=member_id or [],
        requested_layers=set(layer),
        include_completed_chores=include_completed_chores,
        member_match=member_match,
        cursor=cursor,
        limit=limit,
    )


__all__ = ["router"]
