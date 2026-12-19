"""Personal Calendar template endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Response, status
from sqlalchemy.orm import Session

from app.api.calendar_api_support import claim_operation, complete_operation
from app.api.dependencies import get_db_session, require_module_manage
from app.models.enums import UserRole
from app.models.identity import User
from app.modules import MODULE_CALENDAR
from app.schemas.calendar_templates import (
    CreateCalendarTemplateRequest,
    DeleteCalendarTemplateRequest,
)
from app.services.calendar.access import fail
from app.services.calendar.templates import (
    create_template_no_commit,
    delete_template_no_commit,
    list_templates,
    owned_template,
    pack_template,
)


router = APIRouter(prefix="/calendar", tags=["calendar"])
_ROLES = (UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD)
_manage = require_module_manage(MODULE_CALENDAR, *_ROLES)


def _mutation(result: dict, operation_id: str, *, replayed: bool) -> dict:
    return {
        "result": result,
        "operation_id": operation_id,
        "replayed": replayed,
        "affected_dates": [],
    }


@router.get("/templates")
def templates_list(
    response: Response,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    return {
        "items": [
            pack_template(template)
            for template in list_templates(session, actor=actor)
        ]
    }


@router.post("/templates", status_code=status.HTTP_201_CREATED)
def template_create(
    payload: CreateCalendarTemplateRequest,
    response: Response,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    claim = claim_operation(
        session, actor, "template.create", payload.operation_id, payload
    )
    if claim.replayed:
        body = claim.response or {}
        result = body.get("result")
        template_id = result.get("id") if isinstance(result, dict) else None
        if not isinstance(template_id, str):
            fail("service_unavailable", "Stored Calendar operation result is invalid.", 503)
        template = owned_template(session, actor=actor, template_id=template_id)
        return _mutation(
            pack_template(template), payload.operation_id, replayed=True
        )
    template = create_template_no_commit(session, actor=actor, data=payload.template)
    body = _mutation(pack_template(template), payload.operation_id, replayed=False)
    return complete_operation(session, claim, body, status.HTTP_201_CREATED)


@router.delete("/templates/{template_id}")
def template_delete(
    payload: DeleteCalendarTemplateRequest,
    response: Response,
    template_id: str = Path(min_length=1, max_length=36),
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    claim = claim_operation(
        session,
        actor,
        "template.delete",
        payload.operation_id,
        payload,
        resource_id=template_id,
    )
    if claim.replayed:
        stored = claim.response or {}
        result = stored.get("result")
        if not isinstance(result, dict) or result.get("id") != template_id:
            fail("service_unavailable", "Stored Calendar operation result is invalid.", 503)
        return _mutation(result, payload.operation_id, replayed=True)
    template = delete_template_no_commit(
        session,
        actor=actor,
        template_id=template_id,
        expected_version=payload.expected_version,
    )
    body = _mutation(
        {"id": template.id, "version": template.version},
        payload.operation_id,
        replayed=False,
    )
    return complete_operation(session, claim, body)


__all__ = ["router"]
