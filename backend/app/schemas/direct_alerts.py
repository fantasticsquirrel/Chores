from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


DirectAlertModule = Literal["calendar", "chores"]


class DirectAlert(BaseModel):
    key: str = Field(pattern=r"^[0-9a-f]{64}$")
    module: DirectAlertModule
    due_ms: int
    expires_ms: int


class DirectAlertSnapshot(BaseModel):
    version: Literal[1] = 1
    user_id: int
    household_id: int
    binding: str = Field(pattern=r"^[0-9a-f]{64}$")
    now_ms: int
    valid_until_ms: int
    enabled: list[DirectAlertModule]
    alerts: list[DirectAlert] = Field(max_length=256)


__all__ = ["DirectAlert", "DirectAlertModule", "DirectAlertSnapshot"]
