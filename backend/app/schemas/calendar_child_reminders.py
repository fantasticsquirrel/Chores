"""Strict parent-managed child reminder-default contracts."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, model_validator

from app.schemas.calendar import OperationId, StrictModel


class CalendarChildReminderRuleTime(StrictModel):
    id: str | None = Field(default=None, max_length=128)
    kind: Literal["at_start", "offset", "local_time", "time_to_leave"]
    amount: int | None = Field(default=None, ge=0, le=525_600)
    unit: Literal["minutes", "hours", "days", "weeks"] | None = None
    local_time: str | None = Field(
        default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$"
    )

    @model_validator(mode="after")
    def validate_shape(self) -> "CalendarChildReminderRuleTime":
        if self.kind == "offset":
            if self.amount is None or self.unit is None or self.local_time is not None:
                raise ValueError("Offset reminder times require amount and unit only.")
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
                raise ValueError("Local reminder times require local_time only.")
        elif any(value is not None for value in (self.amount, self.unit, self.local_time)):
            raise ValueError("This reminder type has no editable time fields.")
        return self


class CalendarChildReminderDefaultChanges(StrictModel):
    default_timed_rules: list[CalendarChildReminderRuleTime] | None = Field(
        default=None, max_length=5
    )
    default_all_day_rules: list[CalendarChildReminderRuleTime] | None = Field(
        default=None, max_length=5
    )

    @model_validator(mode="after")
    def require_change(self) -> "CalendarChildReminderDefaultChanges":
        if self.default_timed_rules is None and self.default_all_day_rules is None:
            raise ValueError("At least one child reminder default must be provided.")
        return self


class UpdateCalendarChildReminderDefaultsRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    changes: CalendarChildReminderDefaultChanges


class CalendarChildReminderDefaults(StrictModel):
    member_id: str
    display_name: str
    version: int
    default_timed_rules: list[CalendarChildReminderRuleTime]
    default_all_day_rules: list[CalendarChildReminderRuleTime]
    timed_opted_out: bool
    all_day_opted_out: bool


class CalendarChildReminderDefaultsResponse(StrictModel):
    defaults: CalendarChildReminderDefaults


class CalendarChildReminderDefaultsMutation(StrictModel):
    result: CalendarChildReminderDefaults
    operation_id: str
    replayed: bool
    affected_dates: list[str]


__all__ = [
    "CalendarChildReminderDefaultChanges",
    "CalendarChildReminderDefaults",
    "CalendarChildReminderDefaultsMutation",
    "CalendarChildReminderDefaultsResponse",
    "CalendarChildReminderRuleTime",
    "UpdateCalendarChildReminderDefaultsRequest",
]
