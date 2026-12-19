from __future__ import annotations

from datetime import date
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


OpaqueId = Annotated[str, Field(min_length=1, max_length=255)]
FilterText = Annotated[str, Field(min_length=1, max_length=200)]


class CalendarPrivateReadFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")

    member_id: Annotated[list[OpaqueId] | None, Field(max_length=24)] = None
    resource_id: Annotated[list[OpaqueId] | None, Field(max_length=24)] = None
    member_match: Literal["any", "together", "only"] = "any"
    include_visible_to: bool = False
    layer: Annotated[
        list[Literal["events", "chores", "attendance", "birthdays"]] | None,
        Field(max_length=4),
    ] = None
    scope: Annotated[
        list[Literal["personal", "family", "selected"]] | None,
        Field(max_length=3),
    ] = None
    tag: Annotated[list[FilterText] | None, Field(max_length=30)] = None
    status: Annotated[
        list[Literal["confirmed", "tentative", "cancelled", "deleted"]] | None,
        Field(max_length=4),
    ] = None
    busy_mode: Annotated[
        list[Literal["busy", "free", "tentative"]] | None,
        Field(max_length=3),
    ] = None
    conflict: bool | None = None
    location_query: Annotated[str | None, Field(max_length=200)] = None
    homeschool_only: bool = False
    show_completed_chores: bool = False
    cursor: Annotated[str | None, Field(max_length=1000)] = None

    @model_validator(mode="after")
    def normalize_empty_filter_arrays(self) -> Self:
        if self.member_id == []:
            self.member_id = None
        if self.resource_id == []:
            self.resource_id = None
        if self.layer == []:
            self.layer = None
        if self.scope == []:
            self.scope = None
        if self.tag == []:
            self.tag = None
        if self.status == []:
            self.status = None
        if self.busy_mode == []:
            self.busy_mode = None
        return self


class CalendarRangePrivateReadRequest(CalendarPrivateReadFilters):
    start: date
    end: date
    timezone: Annotated[str, Field(min_length=1, max_length=64)]
    limit: Annotated[int, Field(ge=1, le=500)] = 500


class CalendarSearchPrivateReadRequest(CalendarPrivateReadFilters):
    q: Annotated[str, Field(min_length=1, max_length=200)]
    timezone: Annotated[str, Field(min_length=1, max_length=64)] = "UTC"
    start: date | None = None
    end: date | None = None
    limit: Annotated[int, Field(ge=1, le=500)] = 100
