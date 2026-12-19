from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


LayerName = Literal["chores", "attendance", "birthdays"]
LayerStatus = Literal["complete", "partial", "unavailable", "disabled"]
LayerId = Annotated[str, Field(min_length=1, max_length=255)]


class CalendarLayerModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CalendarLayerItem(CalendarLayerModel):
    id: str = Field(min_length=1, max_length=240)
    layer: LayerName
    date: date
    end_date_exclusive: date
    title: str = Field(min_length=1, max_length=255)
    member_ids: list[str] = Field(default_factory=list, max_length=24)
    status: str = Field(min_length=1, max_length=40)
    informational: Literal[True] = True
    href: str | None = Field(default=None, min_length=1, max_length=500)
    projected: bool | None = None

    @model_validator(mode="after")
    def valid_interval(self) -> "CalendarLayerItem":
        if self.end_date_exclusive <= self.date:
            raise ValueError("Layer item end date must be after its start date.")
        if len(set(self.member_ids)) != len(self.member_ids):
            raise ValueError("Layer member IDs must be unique.")
        return self


class CalendarSourceSummary(CalendarLayerModel):
    layer: Literal["events", "chores", "attendance", "birthdays"]
    status: LayerStatus
    count: int = Field(ge=0)
    retry_token: str | None = Field(default=None, min_length=1, max_length=500)


class CalendarLayersResponse(CalendarLayerModel):
    items: list[CalendarLayerItem]
    source_summaries: list[CalendarSourceSummary]
    next_cursor: str | None = None


class DisplayChoreDayCount(CalendarLayerModel):
    date: date
    count: int = Field(ge=0)


class StoredSchoolLink(CalendarLayerModel):
    student_member_ids: list[LayerId] = Field(min_length=1, max_length=12)
    subject_ids: list[LayerId] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def unique_ids(self) -> "StoredSchoolLink":
        if len(set(self.student_member_ids)) != len(self.student_member_ids):
            raise ValueError("School student IDs must be unique.")
        if len(set(self.subject_ids)) != len(self.subject_ids):
            raise ValueError("School subject IDs must be unique.")
        return self


class ValidatedLayerLink(CalendarLayerModel):
    kind: Literal["school", "discovery_activity", "recipe", "chore_reservation", "family_date"]
    source_id: str | None = Field(default=None, min_length=1, max_length=240)
    label: str | None = Field(default=None, min_length=1, max_length=255)
    student_member_ids: list[str] = Field(default_factory=list, max_length=24)
    subject_ids: list[str] = Field(default_factory=list, max_length=50)
    source_revision: str | None = Field(default=None, max_length=160)


__all__ = [
    "CalendarLayerItem",
    "CalendarLayersResponse",
    "CalendarSourceSummary",
    "DisplayChoreDayCount",
    "LayerName",
    "StoredSchoolLink",
    "ValidatedLayerLink",
]
