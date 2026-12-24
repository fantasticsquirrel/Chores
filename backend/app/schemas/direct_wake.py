"""Private registration input and deliberately opaque public status output."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class DirectWakeRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    endpoint: str = Field(min_length=1, max_length=512, strict=True, repr=False)
    p256dh: str = Field(min_length=1, max_length=128, strict=True, repr=False)
    auth: str = Field(min_length=1, max_length=64, strict=True, repr=False)
    binding: str = Field(pattern=r"^[0-9a-f]{64}$", strict=True, repr=False)
    modules: list[Literal["calendar", "chores"]] = Field(min_length=1, max_length=2)

    @field_validator("modules")
    @classmethod
    def unique_modules(cls, modules: list[str]) -> list[str]:
        if len(set(modules)) != len(modules):
            raise ValueError("Modules must be unique.")
        return modules


class DirectWakeStatus(BaseModel):
    origin: str | None
    registered: bool
