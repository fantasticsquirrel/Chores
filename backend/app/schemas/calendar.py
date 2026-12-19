from __future__ import annotations

from datetime import date, datetime
import re
from typing import Annotated, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


OpaqueId = Annotated[str, Field(min_length=1, max_length=255)]
OperationId = Annotated[str, Field(min_length=1, max_length=200)]
ShortText = Annotated[str, Field(min_length=1, max_length=300)]
LongText = Annotated[str, Field(max_length=20_000)]
Timezone = Annotated[str, Field(min_length=1, max_length=64)]
LocalValue = Annotated[str, Field(min_length=10, max_length=32)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


DateValue = date


def _safe_optional_url(value: str | None) -> str | None:
    if value in (None, ""):
        return value
    parsed = urlsplit(value)
    if (
        parsed.scheme.lower() not in {"http", "https"}
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or any(ord(char) < 32 for char in value)
    ):
        raise ValueError("Only ordinary HTTP(S) links are supported.")
    return value


def _timezone(value: str) -> str:
    try:
        ZoneInfo(value)
    except ZoneInfoNotFoundError as exc:
        raise ValueError("Use a recognized IANA time zone.") from exc
    return value


class TimedEventTime(StrictModel):
    all_day: Literal[False]
    start: LocalValue
    end: LocalValue
    timezone: Timezone
    start_offset_choice: Literal["earlier", "later"] | None = None
    end_offset_choice: Literal["earlier", "later"] | None = None

    _zone = field_validator("timezone")(_timezone)

    @model_validator(mode="after")
    def valid_local_values(self):
        for value in (self.start, self.end):
            try:
                datetime.fromisoformat(value)
            except ValueError as exc:
                raise ValueError("Timed values must be local ISO date-times.") from exc
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                raise ValueError("Timed values require a local time.")
            if datetime.fromisoformat(value).tzinfo is not None:
                raise ValueError("Timed inputs are local values without an offset.")
        if datetime.fromisoformat(self.end) <= datetime.fromisoformat(self.start):
            raise ValueError("Event end must be after its start.")
        return self


class AllDayEventTime(StrictModel):
    all_day: Literal[True]
    start: date
    end: date
    timezone: Timezone

    _zone = field_validator("timezone")(_timezone)

    @model_validator(mode="after")
    def exclusive_end(self):
        if self.end <= self.start:
            raise ValueError("All-day end must be after start and is exclusive.")
        return self


EventTime = Annotated[TimedEventTime | AllDayEventTime, Field(discriminator="all_day")]


class RecurrenceEnd(StrictModel):
    kind: Literal["never", "on_date", "after_count"]
    date: DateValue | None = None
    count: Annotated[int | None, Field(ge=1, le=10_000)] = None

    @model_validator(mode="after")
    def matching_value(self):
        if (self.kind == "on_date") != (self.date is not None):
            raise ValueError("on_date recurrence requires exactly one end date.")
        if (self.kind == "after_count") != (self.count is not None):
            raise ValueError("after_count recurrence requires exactly one count.")
        return self


class OrdinalWeekday(StrictModel):
    ordinal: Literal[1, 2, 3, 4, -1]
    weekday: Literal["MO", "TU", "WE", "TH", "FR", "SA", "SU"]


class RecurrenceRule(StrictModel):
    frequency: Literal["daily", "weekly", "monthly", "yearly"]
    interval: Annotated[int, Field(ge=1, le=365)] = 1
    weekdays: Annotated[
        list[Literal["MO", "TU", "WE", "TH", "FR", "SA", "SU"]],
        Field(max_length=7),
    ] = Field(default_factory=list)
    month_days: Annotated[list[Annotated[int, Field(ge=1, le=31)]], Field(max_length=31)] = Field(default_factory=list)
    ordinal_weekday: OrdinalWeekday | None = None
    months: Annotated[list[Annotated[int, Field(ge=1, le=12)]], Field(max_length=12)] = Field(default_factory=list)
    end: RecurrenceEnd = Field(default_factory=lambda: RecurrenceEnd(kind="never"))
    nonexistent_time: Literal["skip"] = "skip"
    ambiguous_time: Literal["earlier", "later"] = "earlier"
    short_month: Literal["skip", "last_day"] = "skip"
    leap_day: Literal["leap_years_only", "feb_28", "mar_1"] = "leap_years_only"
    excluded_dates: Annotated[list[date], Field(max_length=500)] = Field(default_factory=list)
    additional_dates: Annotated[list[date], Field(max_length=500)] = Field(default_factory=list)

    @model_validator(mode="after")
    def no_contradictory_selectors(self):
        if len(set(self.weekdays)) != len(self.weekdays):
            raise ValueError("Recurrence weekdays must be unique.")
        if len(set(self.month_days)) != len(self.month_days):
            raise ValueError("Recurrence month days must be unique.")
        if self.month_days and self.ordinal_weekday:
            raise ValueError("Choose month dates or an ordinal weekday, not both.")
        if self.weekdays and self.frequency not in {"daily", "weekly"}:
            raise ValueError("Weekday selection requires daily or weekly recurrence.")
        if (self.month_days or self.ordinal_weekday) and self.frequency not in {
            "monthly",
            "yearly",
        }:
            raise ValueError("Month-position selection requires monthly or yearly recurrence.")
        if self.months and self.frequency != "yearly":
            raise ValueError("Month selection requires yearly recurrence.")
        if len(set(self.excluded_dates)) != len(self.excluded_dates):
            raise ValueError("Excluded recurrence dates must be unique.")
        if len(set(self.additional_dates)) != len(self.additional_dates):
            raise ValueError("Additional recurrence dates must be unique.")
        if set(self.excluded_dates).intersection(self.additional_dates):
            raise ValueError("A recurrence date cannot be both excluded and added.")
        return self


class EventParticipantInput(StrictModel):
    member_id: OpaqueId
    role: Literal["required", "optional", "driver", "follower"]


class GuestInput(StrictModel):
    display_name: Annotated[str, Field(min_length=1, max_length=255)]
    role: Literal["required", "optional"]


class TransportLegInput(StrictModel):
    driver_member_id: OpaqueId
    kind: Literal["dropoff", "pickup", "round_trip", "other"]
    start: LocalValue
    end: LocalValue
    timezone: Timezone
    offset_choice: Literal["earlier", "later"] | None = None
    resource_ids: Annotated[list[OpaqueId], Field(max_length=8)] = Field(default_factory=list)

    _zone = field_validator("timezone")(_timezone)

    @model_validator(mode="after")
    def valid_interval(self):
        try:
            start = datetime.fromisoformat(self.start)
            end = datetime.fromisoformat(self.end)
        except ValueError as exc:
            raise ValueError("Transport times must be local ISO date-times.") from exc
        if start.tzinfo is not None or end.tzinfo is not None or end <= start:
            raise ValueError("Transport end must be after its local start without offsets.")
        if len(self.resource_ids) != len(set(self.resource_ids)):
            raise ValueError("Transport resource IDs must be unique.")
        return self


class ResourceReservationInput(StrictModel):
    resource_id: OpaqueId
    start: LocalValue
    end: LocalValue
    timezone: Timezone

    _zone = field_validator("timezone")(_timezone)

    @model_validator(mode="after")
    def valid_interval(self):
        try:
            start = datetime.fromisoformat(self.start)
            end = datetime.fromisoformat(self.end)
        except ValueError as exc:
            raise ValueError("Resource times must be local ISO date-times.") from exc
        if start.tzinfo is not None or end.tzinfo is not None or end <= start:
            raise ValueError("Resource reservation end must be after its local start without offsets.")
        return self


class ReminderRuleInput(StrictModel):
    id: OpaqueId | None = None
    kind: Literal["none", "at_start", "offset", "local_time", "time_to_leave"]
    amount: Annotated[int | None, Field(ge=0, le=52_560)] = None
    unit: Literal["minutes", "hours", "days", "weeks"] | None = None
    local_time: Annotated[str | None, Field(pattern=r"^\d{2}:\d{2}$")] = None
    channels: Annotated[
        list[Literal["in_app", "browser_push", "native_push"]], Field(max_length=3)
    ] = Field(default_factory=list)

    @model_validator(mode="after")
    def matching_fields(self):
        if len(self.channels) != len(set(self.channels)):
            raise ValueError("Reminder channels must be unique.")
        if self.kind == "offset":
            if self.amount is None or self.unit is None or self.local_time is not None:
                raise ValueError("Offset reminders require amount and unit only.")
        elif self.kind == "local_time":
            if self.local_time is None or self.amount is not None or self.unit is not None:
                raise ValueError("Local-time reminders require local_time only.")
            try:
                parsed = datetime.strptime(self.local_time, "%H:%M")
            except ValueError as exc:
                raise ValueError("Reminder local_time must be a valid 24-hour time.") from exc
            if parsed.strftime("%H:%M") != self.local_time:
                raise ValueError("Reminder local_time must be a valid 24-hour time.")
        elif self.amount is not None or self.unit is not None or self.local_time is not None:
            raise ValueError("This reminder kind does not accept offset or local-time fields.")
        return self


class ScreenPublicationInput(StrictModel):
    mode: Literal["hidden", "title", "safe_label"] = "hidden"
    safe_label: Annotated[str | None, Field(min_length=1, max_length=300)] = None

    @model_validator(mode="after")
    def label_matches_mode(self):
        if self.mode == "safe_label" and self.safe_label is None:
            raise ValueError("A safe display label is required.")
        if self.mode != "safe_label" and self.safe_label is not None:
            raise ValueError("A safe label is only valid for safe_label mode.")
        return self


class SchoolLinkInput(StrictModel):
    student_member_ids: Annotated[list[OpaqueId], Field(min_length=1, max_length=12)]
    subject_ids: Annotated[list[OpaqueId], Field(max_length=30)] = Field(default_factory=list)


class CalendarSourceLinkInput(StrictModel):
    kind: Literal["discovery_activity", "recipe", "chore_reservation", "family_date"]
    source_id: OpaqueId


class EventWrite(StrictModel):
    title: ShortText
    scope: Literal["personal", "family", "selected"]
    time: EventTime
    organizer_member_id: OpaqueId | None = None
    viewer_member_ids: Annotated[list[OpaqueId], Field(max_length=24)] = Field(default_factory=list)
    participants: Annotated[list[EventParticipantInput], Field(max_length=24)] = Field(default_factory=list)
    guests: Annotated[list[GuestInput], Field(max_length=24)] = Field(default_factory=list)
    description: LongText | None = None
    private_notes: LongText | None = None
    place: Annotated[str | None, Field(max_length=500)] = None
    directions_url: Annotated[str | None, Field(max_length=2048)] = None
    meeting_url: Annotated[str | None, Field(max_length=2048)] = None
    color: Annotated[str | None, Field(pattern=r"^#[0-9a-fA-F]{6}$")] = None
    tags: Annotated[list[Annotated[str, Field(min_length=1, max_length=100)]], Field(max_length=30)] = Field(default_factory=list)
    busy_mode: Literal["busy", "free", "tentative"] = "busy"
    recurrence: RecurrenceRule | None = None
    transport_legs: Annotated[list[TransportLegInput], Field(max_length=12)] = Field(default_factory=list)
    resource_reservations: Annotated[list[ResourceReservationInput], Field(max_length=8)] = Field(default_factory=list)
    reminder_rules: Annotated[list[ReminderRuleInput], Field(max_length=5)] = Field(default_factory=list)
    screen_publication: ScreenPublicationInput = Field(default_factory=ScreenPublicationInput)
    school_link: SchoolLinkInput | None = None
    source_links: Annotated[list[CalendarSourceLinkInput], Field(max_length=12)] = Field(default_factory=list)

    _directions_url = field_validator("directions_url")(_safe_optional_url)
    _meeting_url = field_validator("meeting_url")(_safe_optional_url)

    @model_validator(mode="after")
    def consistent_audience(self):
        ids = [item.member_id for item in self.participants]
        if len(ids) != len(set(ids)):
            raise ValueError("A person may participate only once.")
        if len(self.viewer_member_ids) != len(set(self.viewer_member_ids)):
            raise ValueError("Viewer IDs must be unique.")
        if self.scope == "personal" and self.viewer_member_ids:
            raise ValueError("Personal events cannot add viewers.")
        if self.scope == "selected" and not (self.viewer_member_ids or ids):
            raise ValueError("Selected events require at least one selected person.")
        if len({tag.casefold() for tag in self.tags}) != len(self.tags):
            raise ValueError("Event tags must be unique.")
        resource_ids = [item.resource_id for item in self.resource_reservations]
        if len(resource_ids) != len(set(resource_ids)):
            raise ValueError("A resource may be reserved only once per event.")
        source_keys = [(item.kind, item.source_id) for item in self.source_links]
        if len(source_keys) != len(set(source_keys)):
            raise ValueError("Source links must be unique.")
        if self.school_link is not None:
            if len(self.school_link.student_member_ids) != len(
                set(self.school_link.student_member_ids)
            ):
                raise ValueError("School student IDs must be unique.")
            if len(self.school_link.subject_ids) != len(set(self.school_link.subject_ids)):
                raise ValueError("School subject IDs must be unique.")
        if self.recurrence is not None and self.recurrence.end.kind == "on_date":
            event_start = (
                self.time.start
                if self.time.all_day
                else datetime.fromisoformat(self.time.start).date()
            )
            if self.recurrence.end.date is not None and self.recurrence.end.date < event_start:
                raise ValueError("Recurrence end cannot be before the first event date.")
        return self


class EventChanges(StrictModel):
    title: ShortText | None = None
    scope: Literal["personal", "family", "selected"] | None = None
    time: EventTime | None = None
    organizer_member_id: OpaqueId | None = None
    viewer_member_ids: Annotated[list[OpaqueId], Field(max_length=24)] | None = None
    participants: Annotated[list[EventParticipantInput], Field(max_length=24)] | None = None
    guests: Annotated[list[GuestInput], Field(max_length=24)] | None = None
    description: LongText | None = None
    private_notes: LongText | None = None
    place: Annotated[str | None, Field(max_length=500)] = None
    directions_url: Annotated[str | None, Field(max_length=2048)] = None
    meeting_url: Annotated[str | None, Field(max_length=2048)] = None
    color: Annotated[str | None, Field(pattern=r"^#[0-9a-fA-F]{6}$")] = None
    tags: Annotated[list[Annotated[str, Field(min_length=1, max_length=100)]], Field(max_length=30)] | None = None
    busy_mode: Literal["busy", "free", "tentative"] | None = None
    recurrence: RecurrenceRule | None = None
    transport_legs: Annotated[list[TransportLegInput], Field(max_length=12)] | None = None
    resource_reservations: Annotated[list[ResourceReservationInput], Field(max_length=8)] | None = None
    reminder_rules: Annotated[list[ReminderRuleInput], Field(max_length=5)] | None = None
    screen_publication: ScreenPublicationInput | None = None
    school_link: SchoolLinkInput | None = None
    source_links: Annotated[list[CalendarSourceLinkInput], Field(max_length=12)] | None = None

    _directions_url = field_validator("directions_url")(_safe_optional_url)
    _meeting_url = field_validator("meeting_url")(_safe_optional_url)

    @model_validator(mode="after")
    def nonempty(self):
        if not self.model_fields_set:
            raise ValueError("At least one change is required.")
        return self


class CreateEventRequest(StrictModel):
    operation_id: OperationId
    event: EventWrite
    conflict_acknowledgement_token: Annotated[str | None, Field(max_length=500)] = None


class UpdateEventRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    edit_scope: Literal["occurrence", "following", "series"]
    original_occurrence_key: Annotated[str | None, Field(max_length=128)] = None
    changes: EventChanges
    conflict_acknowledgement_token: Annotated[str | None, Field(max_length=500)] = None


class RecurrenceImpactRequest(StrictModel):
    expected_version: Annotated[int, Field(ge=1)]
    edit_scope: Literal["occurrence", "following", "series"]
    original_occurrence_key: Annotated[str | None, Field(max_length=128)] = None
    changes: EventChanges


class EventMutationRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    edit_scope: Literal["occurrence", "following", "series"] = "series"
    original_occurrence_key: Annotated[str | None, Field(max_length=128)] = None
    conflict_acknowledgement_token: Annotated[str | None, Field(max_length=500)] = None


class RsvpRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    original_occurrence_key: Annotated[str | None, Field(max_length=128)] = None
    response: Literal["going", "maybe", "declined"]
    comment: Annotated[str | None, Field(max_length=1000)] = None
    proposed_time: EventTime | None = None


class DuplicateEventRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    original_occurrence_key: Annotated[str | None, Field(max_length=128)] = None
    time: EventTime | None = None
    title: ShortText | None = None


class CalendarFilter(StrictModel):
    member_ids: Annotated[list[OpaqueId], Field(max_length=24)] = Field(default_factory=list)
    member_match: Literal["any", "together", "only"] = "any"
    include_visible_to: bool = False
    layers: Annotated[list[Literal["events", "chores", "attendance", "birthdays"]], Field(max_length=4)] = Field(default_factory=lambda: ["events"])
    scopes: Annotated[list[Literal["personal", "family", "selected"]], Field(max_length=3)] = Field(default_factory=list)
    tags: Annotated[list[str], Field(max_length=30)] = Field(default_factory=list)
    statuses: Annotated[list[Literal["confirmed", "tentative", "cancelled", "deleted"]], Field(max_length=4)] = Field(default_factory=list)
    busy_modes: Annotated[list[Literal["busy", "free", "tentative"]], Field(max_length=3)] = Field(default_factory=list)
    conflict: bool | None = None
    location_query: Annotated[str | None, Field(max_length=200)] = None
    homeschool_only: bool = False
    show_completed_chores: bool = False


class CreateViewRequest(StrictModel):
    operation_id: OperationId
    name: Annotated[str, Field(min_length=1, max_length=100)]
    mode: Literal["today", "day", "week", "month", "agenda"]
    timezone: Timezone
    week_start: Literal["SU", "MO"]
    time_format: Literal["12h", "24h"]
    filter: CalendarFilter

    _zone = field_validator("timezone")(_timezone)


class UpdateViewRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    name: Annotated[str | None, Field(min_length=1, max_length=100)] = None
    mode: Literal["today", "day", "week", "month", "agenda"] | None = None
    timezone: Timezone | None = None
    week_start: Literal["SU", "MO"] | None = None
    time_format: Literal["12h", "24h"] | None = None
    filter: CalendarFilter | None = None

    _zone = field_validator("timezone")(
        lambda value: _timezone(value) if value is not None else value
    )


class DeleteViewRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]


class CreateResourceRequest(StrictModel):
    operation_id: OperationId
    name: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["vehicle", "room", "equipment", "other"]
    color: Annotated[str | None, Field(pattern=r"^#[0-9a-fA-F]{6}$")] = None


class UpdateResourceRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    name: Annotated[str | None, Field(min_length=1, max_length=255)] = None
    kind: Literal["vehicle", "room", "equipment", "other"] | None = None
    color: Annotated[str | None, Field(pattern=r"^#[0-9a-fA-F]{6}$")] = None
    active: bool | None = None

    @model_validator(mode="after")
    def changes_required(self):
        if not (self.model_fields_set - {"operation_id", "expected_version"}):
            raise ValueError("At least one resource change is required.")
        return self


class DeleteResourceRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]


# Service aliases used by collaborators without importing transport routes.
EventWriteData = EventWrite
EventCreateData = EventWrite
EventUpdateData = EventChanges
