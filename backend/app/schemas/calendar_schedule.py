from __future__ import annotations

from datetime import date as Date, time
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator, model_validator

from app.schemas.calendar import (
    EventTime,
    OpaqueId,
    RecurrenceRule,
    ResourceReservationInput,
    StrictModel,
    Timezone,
    TransportLegInput,
)


Weekday = Literal["MO", "TU", "WE", "TH", "FR", "SA", "SU"]


def _validate_zone(value: str) -> str:
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError("Use a recognized IANA time zone.") from exc
    return value


class AvailabilityExclude(StrictModel):
    event_id: OpaqueId
    original_occurrence_key: Annotated[str | None, Field(max_length=128)] = None
    expected_version: Annotated[int, Field(ge=1)]


class AvailabilityProposedCandidate(StrictModel):
    time: EventTime
    busy_mode: Literal["busy", "free", "tentative"] = "busy"
    transport_legs: Annotated[
        list[TransportLegInput], Field(max_length=12)
    ] = Field(default_factory=list)
    resource_reservations: Annotated[
        list[ResourceReservationInput], Field(max_length=8)
    ] = Field(default_factory=list)


class AvailabilityRequest(StrictModel):
    required_member_ids: Annotated[list[OpaqueId], Field(max_length=12)] = Field(default_factory=list)
    optional_member_ids: Annotated[list[OpaqueId], Field(max_length=12)] = Field(default_factory=list)
    resource_ids: Annotated[list[OpaqueId], Field(max_length=8)] = Field(default_factory=list)
    driver_member_ids: Annotated[list[OpaqueId], Field(max_length=8)] = Field(default_factory=list)
    duration_minutes: Annotated[int, Field(ge=5, le=10_080)]
    window_start: Date
    window_end: Date
    timezone: Timezone
    earliest_local_time: time = time(7)
    latest_local_time: time = time(21)
    preferred_weekdays: Annotated[list[Weekday], Field(max_length=7)] = Field(default_factory=list)
    step_minutes: Annotated[int, Field(ge=5, le=60)] = 15
    buffer_before_minutes: Annotated[int, Field(ge=0, le=1440)] = 0
    buffer_after_minutes: Annotated[int, Field(ge=0, le=1440)] = 0
    exclude: AvailabilityExclude | None = None
    recurrence: RecurrenceRule | None = None
    proposed_candidate: AvailabilityProposedCandidate | None = None

    _zone = field_validator("timezone")(_validate_zone)

    @model_validator(mode="after")
    def bounded_and_unique(self) -> "AvailabilityRequest":
        if self.window_end <= self.window_start:
            raise ValueError("Availability window end must be after its start.")
        if (self.window_end - self.window_start).days > 90:
            raise ValueError("Availability windows cannot exceed 90 days.")
        if self.latest_local_time <= self.earliest_local_time:
            raise ValueError("Latest local time must be after earliest local time.")
        if self.step_minutes % 5:
            raise ValueError("Availability step must be a multiple of five minutes.")
        groups = (
            self.required_member_ids,
            self.optional_member_ids,
            self.driver_member_ids,
            self.resource_ids,
        )
        if any(len(group) != len(set(group)) for group in groups):
            raise ValueError("Availability IDs must be unique within each role.")
        if not any(groups):
            raise ValueError("Availability requires a person or resource.")
        if set(self.required_member_ids) & set(self.optional_member_ids):
            raise ValueError("A member cannot be both required and optional.")
        if len(set(self.preferred_weekdays)) != len(self.preferred_weekdays):
            raise ValueError("Preferred weekdays must be unique.")
        if self.proposed_candidate is not None:
            proposed_drivers = {
                item.driver_member_id for item in self.proposed_candidate.transport_legs
            }
            proposed_resources = {
                item.resource_id
                for item in self.proposed_candidate.resource_reservations
            }
            proposed_resources.update(
                resource_id
                for item in self.proposed_candidate.transport_legs
                for resource_id in item.resource_ids
            )
            if proposed_drivers != set(self.driver_member_ids):
                raise ValueError(
                    "Proposed transport drivers must match driver_member_ids."
                )
            if proposed_resources != set(self.resource_ids):
                raise ValueError(
                    "Proposed resources must match resource_ids."
                )
        return self


class ConflictResponse(StrictModel):
    subject_kind: Literal["member", "resource"]
    subject_id: OpaqueId | None = None
    start: str
    end: str
    timezone: Timezone
    severity: Literal["blocking", "warning", "unknown"]
    reason: Literal[
        "busy", "tentative", "travel", "buffer", "resource_reserved", "availability_unknown"
    ]
    label: str


class AlternativeResponse(StrictModel):
    start: str
    end: str
    timezone: Timezone
    optional_clash_count: int
    travel_pressure: int
    conflicts: list[ConflictResponse]


class CheckedHorizonResponse(StrictModel):
    start: Date
    end: Date
    complete: bool
    occurrence_count: int


class AvailabilityResponse(StrictModel):
    conflicts: list[ConflictResponse]
    alternatives: list[AlternativeResponse]
    checked_horizon: CheckedHorizonResponse
    conflict_acknowledgement_token: str | None = None


class RecurrencePreviewRequest(StrictModel):
    time: EventTime
    recurrence: RecurrenceRule
    timezone: Timezone
    count: Annotated[int, Field(ge=1, le=100)] = 5

    _zone = field_validator("timezone")(_validate_zone)

    @model_validator(mode="after")
    def matching_timezone(self) -> "RecurrencePreviewRequest":
        if self.time.timezone != self.timezone:
            raise ValueError("Preview timezone must match the event time timezone.")
        return self


class RecurrencePreviewOccurrence(StrictModel):
    original_occurrence_key: str
    start: str
    end: str
    display_start_date: Date
    display_end_date_exclusive: Date


class RecurrenceWarning(StrictModel):
    code: Literal[
        "nonexistent_time_skipped",
        "ambiguous_time_earlier",
        "short_month_skipped",
        "leap_day_skipped",
        "complexity_limit",
    ]
    message: str
    date: Date | None = None


class RecurrencePreviewResponse(StrictModel):
    occurrences: list[RecurrencePreviewOccurrence]
    warnings: list[RecurrenceWarning]
    checked_through: Date
