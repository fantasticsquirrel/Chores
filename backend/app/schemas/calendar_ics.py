from __future__ import annotations

from datetime import date
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator, model_validator

from app.schemas.calendar import CalendarFilter, OperationId, StrictModel


def _timezone(value: str) -> str:
    try:
        ZoneInfo(value)
    except ZoneInfoNotFoundError as exc:
        raise ValueError("Use a recognized IANA time zone.") from exc
    return value


class IcsCommitSelection(StrictModel):
    item_id: Annotated[str, Field(min_length=1, max_length=80)]
    action: Literal["create", "skip", "review_update"]
    timezone: Annotated[str | None, Field(min_length=1, max_length=64)] = None
    publish: bool

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str | None) -> str | None:
        return _timezone(value) if value is not None else None


class IcsCommitRequest(StrictModel):
    operation_id: OperationId
    selections: Annotated[list[IcsCommitSelection], Field(max_length=1000)]

    @model_validator(mode="after")
    def unique_items(self):
        ids = [selection.item_id for selection in self.selections]
        if len(ids) != len(set(ids)):
            raise ValueError("Each preview item may be selected only once.")
        return self


class IcsExportRequest(StrictModel):
    operation_id: OperationId
    start: date
    end: date
    timezone: Annotated[str, Field(min_length=1, max_length=64)]
    filter: CalendarFilter = Field(default_factory=CalendarFilter)
    event_ids: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=36)]],
        Field(max_length=500),
    ] | None = None
    include_cancelled: bool = False

    _valid_timezone = field_validator("timezone")(_timezone)

    @model_validator(mode="after")
    def bounded_range_and_ids(self):
        if self.end <= self.start or (self.end - self.start).days > 62:
            raise ValueError("Export ranges must be positive and at most 62 days.")
        if self.event_ids is not None and len(self.event_ids) != len(set(self.event_ids)):
            raise ValueError("Export event IDs must be unique.")
        return self
