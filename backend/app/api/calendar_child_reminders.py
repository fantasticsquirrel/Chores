"""Parent-managed child Calendar reminder default times."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Response
from sqlalchemy.orm import Session

from app.api.calendar_api_support import claim_operation, complete_operation
from app.api.dependencies import get_db_session, require_module_manage
from app.models.enums import UserRole
from app.models.identity import User
from app.modules import MODULE_CALENDAR
from app.schemas.calendar_child_reminders import (
    CalendarChildReminderDefaultsMutation,
    CalendarChildReminderDefaultsResponse,
    UpdateCalendarChildReminderDefaultsRequest,
)
from app.services.calendar.child_reminders import (
    child_reminder_defaults,
    update_child_reminder_defaults_no_commit,
)


router = APIRouter(tags=["calendar-child-reminders"])
_parent_manage = require_module_manage(
    MODULE_CALENDAR, UserRole.PARENT_ADMIN, UserRole.PARENT
)


def _mutation(result: dict, operation_id: str, *, replayed: bool) -> dict:
    return {
        "result": result,
        "operation_id": operation_id,
        "replayed": replayed,
        "affected_dates": [],
    }


@router.get(
    "/members/{opaque_member_id}/reminder-defaults",
    response_model=CalendarChildReminderDefaultsResponse,
)
def get_child_reminder_defaults(
    response: Response,
    opaque_member_id: str = Path(min_length=36, max_length=36),
    actor: User = Depends(_parent_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    defaults = child_reminder_defaults(
        session, actor=actor, member_id=opaque_member_id
    )
    session.commit()
    return {"defaults": defaults}


@router.patch(
    "/members/{opaque_member_id}/reminder-defaults",
    response_model=CalendarChildReminderDefaultsMutation,
)
def patch_child_reminder_defaults(
    payload: UpdateCalendarChildReminderDefaultsRequest,
    response: Response,
    opaque_member_id: str = Path(min_length=36, max_length=36),
    actor: User = Depends(_parent_manage),
    session: Session = Depends(get_db_session),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    # Resolve before idempotency so a replay cannot retain data after access loss.
    child_reminder_defaults(session, actor=actor, member_id=opaque_member_id)
    claim = claim_operation(
        session,
        actor,
        "child_reminder_defaults.update",
        payload.operation_id,
        payload,
        resource_id=opaque_member_id,
    )
    if claim.replayed:
        current = child_reminder_defaults(
            session, actor=actor, member_id=opaque_member_id
        )
        return _mutation(current, payload.operation_id, replayed=True)
    result = update_child_reminder_defaults_no_commit(
        session,
        actor=actor,
        member_id=opaque_member_id,
        expected_version=payload.expected_version,
        changes=payload.changes,
    )
    return complete_operation(
        session,
        claim,
        _mutation(result, payload.operation_id, replayed=False),
    )


__all__ = ["router"]
