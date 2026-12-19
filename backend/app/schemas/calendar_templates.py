"""Strict allowlisted contracts for personal Calendar templates."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CalendarTemplateReminderRule(StrictModel):
    kind: Literal["none", "at_start", "offset", "local_time", "time_to_leave"]
    amount: Annotated[int | None, Field(ge=0, le=525_600)] = None
    unit: Literal["minutes", "hours", "days", "weeks"] | None = None
    local_time: Annotated[
        str | None, Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    ] = None
    channels: Annotated[
        list[Literal["in_app", "browser_push", "native_push"]],
        Field(min_length=1, max_length=3),
    ]

    @model_validator(mode="after")
    def matching_fields(self) -> "CalendarTemplateReminderRule":
        if len(self.channels) != len(set(self.channels)):
            raise ValueError("Reminder channels must be unique.")
        if self.kind == "offset":
            if self.amount is None or self.unit is None or self.local_time is not None:
                raise ValueError("Offset reminders require amount and unit only.")
            maximum = {
                "minutes": 525_600,
                "hours": 8_760,
                "days": 365,
                "weeks": 52,
            }[self.unit]
            if self.amount > maximum:
                raise ValueError("Reminder offsets cannot exceed one year.")
        elif self.kind == "local_time":
            if self.local_time is None or self.amount is not None or self.unit is not None:
                raise ValueError("Local-time reminders require local_time only.")
        elif any(value is not None for value in (self.amount, self.unit, self.local_time)):
            raise ValueError(
                "This reminder kind does not accept offset or local-time fields."
            )
        return self


class CalendarTemplateWrite(StrictModel):
    name: Annotated[str, Field(min_length=1, max_length=100)]
    title: Annotated[str, Field(min_length=1, max_length=300)]
    color: Annotated[str | None, Field(pattern=r"^#[0-9a-fA-F]{6}$")] = None
    tags: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=100)]],
        Field(max_length=30),
    ] = Field(default_factory=list)
    all_day: bool
    duration_minutes: Annotated[int | None, Field(ge=1, le=10_080)] = None
    reminder_rules: Annotated[
        list[CalendarTemplateReminderRule] | None, Field(max_length=5)
    ] = None

    @field_validator("name")
    @classmethod
    def normalized_name_fits(cls, value: str) -> str:
        if len(value.casefold()) > 100:
            raise ValueError("Normalized template name is too long.")
        return value

    @model_validator(mode="after")
    def reusable_defaults_only(self) -> "CalendarTemplateWrite":
        if self.all_day != (self.duration_minutes is None):
            raise ValueError(
                "All-day templates omit duration; timed templates require duration_minutes."
            )
        if len({tag.casefold() for tag in self.tags}) != len(self.tags):
            raise ValueError("Template tags must be unique.")
        if self.reminder_rules is not None:
            none_rules = [rule for rule in self.reminder_rules if rule.kind == "none"]
            if none_rules and len(self.reminder_rules) != 1:
                raise ValueError("The explicit None reminder cannot be combined.")
        return self


class CreateCalendarTemplateRequest(StrictModel):
    operation_id: Annotated[str, Field(min_length=1, max_length=200)]
    template: CalendarTemplateWrite


class DeleteCalendarTemplateRequest(StrictModel):
    operation_id: Annotated[str, Field(min_length=1, max_length=200)]
    expected_version: Annotated[int, Field(ge=1)]


__all__ = [
    "CalendarTemplateReminderRule",
    "CalendarTemplateWrite",
    "CreateCalendarTemplateRequest",
    "DeleteCalendarTemplateRequest",
]
