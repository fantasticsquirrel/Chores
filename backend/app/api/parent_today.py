from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_roles
from app.models import User
from app.models.enums import UserRole
from app.schemas.parent_today import ParentToday, TodaySectionKey
from app.services.parent_today import build_parent_today

router = APIRouter(prefix="/parent", tags=["parent-today"])
_REQUIRE_PARENT = require_roles(UserRole.PARENT_ADMIN, UserRole.PARENT)


@router.get("/today", response_model=ParentToday)
def get_parent_today(
    section: TodaySectionKey | None = Query(default=None),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_PARENT),
) -> ParentToday:
    return build_parent_today(session, user, section)


__all__ = ["router"]
