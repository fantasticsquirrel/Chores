from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, Path, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.dependencies import (
    get_db_session,
    require_module_manage,
    require_module_view,
)
from app.models.calendar import CalendarEvent
from app.models.enums import UserRole
from app.models.identity import User
from app.modules import MODULE_CALENDAR
from app.schemas.calendar_ics import IcsCommitRequest, IcsExportRequest
from app.schemas.calendar_export_consent import UpdateCalendarExportConsentRequest
from app.api.calendar_api_support import claim_operation, complete_operation
from app.services.calendar.access import fail
from app.services.calendar.export_consent import (
    export_consent_item,
    list_export_consent,
    update_child_export_consent_no_commit,
)
from app.services.calendar.ics import (
    commit_ics_import_no_commit,
    export_ics,
    preview_ics_import,
)
from app.services.calendar.ics_parse import MAX_ICS_BYTES


router = APIRouter(tags=["calendar-ics"])
_parent_manage = require_module_manage(
    MODULE_CALENDAR, UserRole.PARENT_ADMIN, UserRole.PARENT
)
_export_view = require_module_view(
    MODULE_CALENDAR, UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD
)


def _consent_mutation(result: dict, operation_id: str, *, replayed: bool) -> dict:
    return {
        "result": result,
        "operation_id": operation_id,
        "replayed": replayed,
        "affected_dates": [],
    }


@router.get("/export-consent")
def export_consent_current(
    response: Response,
    actor: User = Depends(_export_view),
    session: Session = Depends(get_db_session),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    result = list_export_consent(session, actor=actor)
    session.commit()
    return result


@router.put("/export-consent/{member_id}")
def export_consent_update(
    payload: UpdateCalendarExportConsentRequest,
    response: Response,
    member_id: str = Path(min_length=36, max_length=36),
    actor: User = Depends(_parent_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    claim = claim_operation(
        session,
        actor,
        "export_consent.update",
        payload.operation_id,
        payload,
        resource_id=member_id,
    )
    if claim.replayed:
        current = export_consent_item(
            session, actor=actor, member_id=member_id
        )
        return _consent_mutation(
            current, payload.operation_id, replayed=True
        )
    result = update_child_export_consent_no_commit(
        session,
        actor=actor,
        member_id=member_id,
        expected_version=payload.expected_version,
        enabled=payload.enabled,
    )
    body = _consent_mutation(result, payload.operation_id, replayed=False)
    return complete_operation(session, claim, body)


@router.post("/imports/preview", status_code=201)
async def import_preview(
    file: Annotated[UploadFile, File()],
    operation_id: Annotated[str, Form(min_length=1, max_length=200)],
    default_timezone: Annotated[str, Form(min_length=1, max_length=64)],
    response: Response,
    actor: User = Depends(_parent_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    payload = await file.read(MAX_ICS_BYTES + 1)
    await file.close()
    if len(payload) > MAX_ICS_BYTES:
        fail("file_too_large", "iCalendar files may be at most 2 MiB.", 422)
    preview = preview_ics_import(
        session,
        identity=actor,
        payload=payload,
        operation_id=operation_id,
        default_timezone=default_timezone,
    )
    session.commit()
    response.headers["Cache-Control"] = "private, no-store"
    return {"preview": preview.as_dict()}


@router.post("/imports/{preview_id}/commit")
def import_commit(
    preview_id: str,
    payload: IcsCommitRequest,
    response: Response,
    actor: User = Depends(_parent_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    result = commit_ics_import_no_commit(
        session,
        identity=actor,
        preview_id=preview_id,
        operation_id=payload.operation_id,
        selections=payload.selections,
    )
    changed_ids = result.created_event_ids + result.updated_event_ids
    affected = sorted(
        {
            event.start_local[:10]
            for event in session.scalars(
                select(CalendarEvent).where(
                    CalendarEvent.household_id == actor.household_id,
                    CalendarEvent.id.in_(tuple(changed_ids) or ("",)),
                )
            )
        }
    )
    body = {
        "result": result.result_dict(),
        "operation_id": payload.operation_id,
        "replayed": result.replayed,
        "affected_dates": affected,
    }
    session.commit()
    response.headers["Cache-Control"] = "private, no-store"
    return body


@router.post("/exports")
def export_calendar(
    payload: IcsExportRequest,
    actor: User = Depends(_export_view),
    session: Session = Depends(get_db_session),
) -> Response:
    zone = ZoneInfo(payload.timezone)
    range_start = datetime.combine(payload.start, datetime.min.time(), zone).astimezone(UTC)
    range_end = datetime.combine(payload.end, datetime.min.time(), zone).astimezone(UTC)
    content = export_ics(
        session,
        identity=actor,
        range_start=range_start,
        range_end=range_end,
        timezone=payload.timezone,
        event_ids=payload.event_ids,
        include_cancelled=payload.include_cancelled,
        filters=payload.filter.model_dump(mode="json"),
    )
    return Response(
        content=content,
        media_type="text/calendar; charset=utf-8",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Disposition": 'attachment; filename="family-calendar.ics"',
            "X-Content-Type-Options": "nosniff",
        },
    )
