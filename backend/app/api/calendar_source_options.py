"""Authorized read-only source choices for Calendar event editors."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_module_manage
from app.models.enums import UserRole
from app.models.identity import User
from app.modules import MODULE_CALENDAR
from app.services.calendar.source_options import SourceOptionKind, source_options


MemberId = Annotated[str, Field(min_length=1, max_length=255)]


class SourceOptionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: SourceOptionKind
    selected_child_member_ids: list[MemberId] = Field(min_length=1, max_length=24)

    @model_validator(mode="after")
    def unique_members(self) -> "SourceOptionsRequest":
        if len(set(self.selected_child_member_ids)) != len(
            self.selected_child_member_ids
        ):
            raise ValueError("Selected child member IDs must be unique.")
        return self


class SourceOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["discovery_activity", "chore_reservation"]
    source_id: str = Field(min_length=1, max_length=240)
    title: str = Field(min_length=1, max_length=255)


class SourceOptionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: SourceOptionKind
    options: list[SourceOption] = Field(max_length=500)


router = APIRouter(prefix="/calendar", tags=["calendar"])
_manage = require_module_manage(
    MODULE_CALENDAR, UserRole.PARENT_ADMIN, UserRole.PARENT
)


@router.post("/source-options", response_model=SourceOptionsResponse)
def calendar_source_options(
    payload: SourceOptionsRequest,
    response: Response,
    actor: User = Depends(_manage),
    session: Session = Depends(get_db_session),
) -> SourceOptionsResponse:
    response.headers["Cache-Control"] = "private, no-store"
    options = source_options(
        session,
        actor=actor,
        kind=payload.kind,
        selected_child_member_ids=payload.selected_child_member_ids,
    )
    return SourceOptionsResponse(kind=payload.kind, options=options)


__all__ = ["router"]
