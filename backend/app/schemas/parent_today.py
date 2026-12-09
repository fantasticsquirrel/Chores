from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, Field


class TodaySectionKey(StrEnum):
    APPROVALS = "approvals"
    DUE = "due"
    HOMESCHOOL = "homeschool"
    INBOX = "inbox"


class TodaySample(BaseModel):
    id: int
    label: str
    child_id: int | None
    count: int = Field(ge=0)


class TodaySectionOk(BaseModel):
    status: Literal["ok"] = "ok"
    count: int = Field(ge=0)
    samples: list[TodaySample] = Field(max_length=3)


class TodaySectionUnavailable(BaseModel):
    status: Literal["unavailable"] = "unavailable"


TodaySection = TodaySectionOk | TodaySectionUnavailable


class TodayHousehold(BaseModel):
    active_children: int = Field(ge=0)
    total_owed_cents: int


class ParentToday(BaseModel):
    date: str
    timezone: str
    next_day_at: str
    sections: dict[TodaySectionKey, TodaySection]
    household: TodayHousehold | None


__all__ = [
    "ParentToday",
    "TodayHousehold",
    "TodaySample",
    "TodaySection",
    "TodaySectionKey",
    "TodaySectionOk",
    "TodaySectionUnavailable",
]
