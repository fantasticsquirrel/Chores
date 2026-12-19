from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Channel = Literal["in_app", "browser_push", "native_push"]
ChannelState = Literal["enabled", "disabled", "permission_denied", "unavailable"]


class ReminderRuleSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str | None = Field(default=None, max_length=128)
    kind: Literal["none", "at_start", "offset", "local_time", "time_to_leave"]
    amount: int | None = Field(default=None, ge=0, le=525600)
    unit: Literal["minutes", "hours", "days", "weeks"] | None = None
    local_time: str | None = Field(default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    channels: list[Channel] = Field(default_factory=lambda: ["in_app"], min_length=1, max_length=3)

    @model_validator(mode="after")
    def validate_shape(self) -> "ReminderRuleSchema":
        if len(set(self.channels)) != len(self.channels):
            raise ValueError("Reminder channels must be unique.")
        if self.kind == "offset":
            if self.amount is None or self.unit is None or self.local_time is not None:
                raise ValueError("Offset reminders require amount and unit only.")
            maximum = {"minutes": 525_600, "hours": 8_760, "days": 365, "weeks": 52}[self.unit]
            if self.amount > maximum:
                raise ValueError("Reminder offsets cannot exceed one year.")
        elif self.kind == "local_time":
            if self.local_time is None or self.amount is not None or self.unit is not None:
                raise ValueError("Local-time reminders require local_time only.")
        elif any(
            value is not None for value in (self.amount, self.unit, self.local_time)
        ):
            raise ValueError("Reminder rule includes fields that do not apply to its kind.")
        return self


class ReminderCategorySchema(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tag: str = Field(min_length=1, max_length=64)
    rules: list[ReminderRuleSchema] = Field(max_length=5)


class QuietHoursSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool
    start: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    timezone: str = Field(min_length=1, max_length=64)


class ReminderChannelStateSchema(BaseModel):
    channel: Channel
    state: ChannelState


class CalendarReminderPreferencesSchema(BaseModel):
    version: int
    default_timed_rules: list[ReminderRuleSchema]
    default_all_day_rules: list[ReminderRuleSchema]
    categories: list[ReminderCategorySchema]
    invitations: bool
    upcoming: bool
    request_decisions: bool
    changes: bool
    cancellations: bool
    conflict_alerts: bool
    morning_digest: bool
    weekly_digest: bool
    quiet_hours: QuietHoursSchema
    channel_states: list[ReminderChannelStateSchema]


class NextAlertSchema(BaseModel):
    at: datetime
    channel: Channel
    state: ChannelState


class CalendarReminderPreferencesResponse(BaseModel):
    preferences: CalendarReminderPreferencesSchema
    next_alert: NextAlertSchema | None = None


class CalendarReminderPreferenceChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")
    default_timed_rules: list[ReminderRuleSchema] | None = Field(default=None, max_length=5)
    default_all_day_rules: list[ReminderRuleSchema] | None = Field(default=None, max_length=5)
    categories: list[ReminderCategorySchema] | None = Field(default=None, max_length=50)
    invitations: bool | None = None
    upcoming: bool | None = None
    request_decisions: bool | None = None
    changes: bool | None = None
    cancellations: bool | None = None
    conflict_alerts: bool | None = None
    morning_digest: bool | None = None
    weekly_digest: bool | None = None
    quiet_hours: QuietHoursSchema | None = None
    browser_push_state: ChannelState | None = None
    native_push_state: ChannelState | None = None


class CalendarReminderPreferenceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    expected_version: int = Field(ge=1)
    changes: CalendarReminderPreferenceChanges


class CalendarReminderSnooze(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    until: datetime


class CalendarReminderDismiss(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    mute_series: bool = False
