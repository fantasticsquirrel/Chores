from __future__ import annotations

from fastapi import APIRouter, Depends, Response
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_module_view
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.calendar_schedule import (
    AvailabilityRequest,
    AvailabilityResponse,
    RecurrencePreviewRequest,
    RecurrencePreviewResponse,
)
from app.services.calendar.access import CalendarError
from app.services.calendar.availability import calculate_availability
from app.services.calendar.recurrence import preview_recurrence
from app.services.calendar.schedule import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    ScheduleError,
    ScheduleLimitError,
    UnknownTimeZoneError,
)


router = APIRouter(tags=["calendar"])
_require_calendar_view = require_module_view(
    "calendar", UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD
)


def _calendar_error(error: CalendarError) -> JSONResponse:
    body: dict[str, object] = {
        "error": {"code": error.code, "message": error.message}
    }
    if error.extra:
        body["error"].update(error.extra)  # type: ignore[union-attr]
    return JSONResponse(
        status_code=error.status_code,
        content=body,
        headers={"Cache-Control": "private, no-store"},
    )


def _schedule_error(error: ScheduleError) -> JSONResponse:
    if isinstance(error, AmbiguousLocalTimeError):
        code = "ambiguous_local_time"
        field_errors = [
            {
                "field": "time",
                "code": code,
                "message": "Choose the earlier or later UTC offset for this local time.",
            }
        ]
    elif isinstance(error, NonexistentLocalTimeError):
        code = "invalid_local_time"
        field_errors = [
            {
                "field": "time",
                "code": code,
                "message": f"That local time does not exist; try {error.alternative.replace(tzinfo=None).isoformat(timespec='minutes')}.",
            }
        ]
    elif isinstance(error, UnknownTimeZoneError):
        code = "validation_error"
        field_errors = [{"field": "timezone", "code": "unknown_timezone", "message": "Use a recognized IANA time zone."}]
    elif isinstance(error, ScheduleLimitError):
        code = "invalid_recurrence"
        field_errors = [{"field": "recurrence", "code": "complexity_limit", "message": str(error)}]
    else:
        code = "invalid_recurrence"
        field_errors = [{"field": "recurrence", "code": error.code.lower(), "message": str(error)}]
    return JSONResponse(
        status_code=422,
        content={"error": {"code": code, "message": str(error), "field_errors": field_errors}},
        headers={"Cache-Control": "private, no-store"},
    )


@router.post("/recurrence/preview", response_model=RecurrencePreviewResponse)
def recurrence_preview(
    payload: RecurrencePreviewRequest,
    response: Response,
    _: User = Depends(_require_calendar_view),
) -> dict[str, object] | JSONResponse:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return preview_recurrence(payload.time, payload.recurrence, count=payload.count)
    except ScheduleError as error:
        return _schedule_error(error)


@router.post("/availability", response_model=AvailabilityResponse)
def availability_preview(
    payload: AvailabilityRequest,
    response: Response,
    current_user: User = Depends(_require_calendar_view),
    session: Session = Depends(get_db_session),
) -> dict[str, object] | JSONResponse:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return calculate_availability(session, current_user, payload)
    except CalendarError as error:
        return _calendar_error(error)
    except ScheduleError as error:
        return _schedule_error(error)
