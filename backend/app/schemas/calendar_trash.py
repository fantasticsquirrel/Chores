from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from app.schemas.calendar import StrictModel


class CalendarTrashRestore(StrictModel):
    event_id: str
    expected_version: Annotated[int, Field(ge=1)]
    edit_scope: Literal["occurrence", "following", "series"]
    original_occurrence_key: str | None = None


class CalendarTrashItem(StrictModel):
    event_id: str
    title: str
    version: Annotated[int, Field(ge=1)]
    edit_scope: Literal["occurrence", "following", "series"]
    original_occurrence_key: str | None = None
    occurrence_date: str
    deleted_at: str
    recoverable_until: str
    restore: CalendarTrashRestore


class CalendarTrashPage(StrictModel):
    items: list[CalendarTrashItem]
    next_cursor: str | None = None


__all__ = ["CalendarTrashItem", "CalendarTrashPage", "CalendarTrashRestore"]
