from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, model_validator

from app.schemas.calendar import EventTime, EventWrite, RecurrenceRule, StrictModel


OpaqueId = Annotated[str, Field(min_length=1, max_length=255)]
OperationId = Annotated[str, Field(min_length=1, max_length=128)]
Note = Annotated[str, Field(max_length=4000)]


class Proposal(StrictModel):
    title: Annotated[str, Field(min_length=1, max_length=255)]
    time: EventTime
    requested_scope: Literal["personal", "family", "selected"]
    suggested_member_ids: Annotated[list[OpaqueId], Field(max_length=50)]
    duration_minutes: Annotated[int | None, Field(ge=1, le=527_040)] = None
    public_description: Annotated[str | None, Field(max_length=4000)] = None
    needs_ride: bool
    recurrence: RecurrenceRule | None = None
    private_fields_present: bool

    @model_validator(mode="after")
    def unique_members(self):
        if len(self.suggested_member_ids) != len(set(self.suggested_member_ids)):
            raise ValueError("Suggested members must be unique.")
        return self


class CreateCalendarRequest(StrictModel):
    operation_id: OperationId
    kind: Literal["new_event", "promote_event", "change_event", "cancel_event"]
    source_event_id: OpaqueId | None = None
    source_event_version: Annotated[int | None, Field(ge=1)] = None
    original_occurrence_key: Annotated[str | None, Field(max_length=255)] = None
    recurrence_scope: Literal["occurrence", "following", "series"] | None = None
    proposal: Proposal
    requester_note: Note | None = None

    @model_validator(mode="after")
    def source_matches_kind(self):
        source_fields = self.source_event_id is not None and self.source_event_version is not None
        if self.kind == "new_event" and source_fields:
            raise ValueError("New-event proposals cannot name a source event.")
        if self.kind != "new_event" and not source_fields:
            raise ValueError("This request kind requires a source event and version.")
        if (self.source_event_id is None) != (self.source_event_version is None):
            raise ValueError("Source event and version must be supplied together.")
        if self.recurrence_scope is not None and self.source_event_id is None:
            raise ValueError("A recurrence scope requires a source event.")
        if self.original_occurrence_key is not None and self.source_event_id is None:
            raise ValueError("An original occurrence key requires a source event.")
        if self.original_occurrence_key is not None and self.recurrence_scope is None:
            raise ValueError("An original occurrence key requires a recurrence scope.")
        if (
            self.recurrence_scope in {"occurrence", "following"}
            and self.original_occurrence_key is None
        ):
            raise ValueError("This recurrence scope requires an original occurrence key.")
        return self


class UpdateCalendarRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    proposal: Proposal
    requester_note: Note | None = None


class WithdrawCalendarRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]


class DecideCalendarRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=1)]
    decision: Literal["approve", "edit_and_approve", "suggest_change", "decline"]
    source_event_expected_version: Annotated[int | None, Field(ge=1)] = None
    published_event: EventWrite | None = None
    decision_note: Note | None = None
    conflict_acknowledgement_token: Annotated[str | None, Field(max_length=500)] = None

    @model_validator(mode="after")
    def decision_shape(self):
        if self.decision == "edit_and_approve" and self.published_event is None:
            raise ValueError("Edit and approve requires the final published event.")
        if self.decision not in {"approve", "edit_and_approve"} and (
            self.published_event is not None
            or self.source_event_expected_version is not None
            or self.conflict_acknowledgement_token is not None
        ):
            raise ValueError("Publication fields are valid only for approval decisions.")
        return self


class RequesterMember(StrictModel):
    id: OpaqueId
    display_name: str
    accent: str


class CalendarRequestResponse(StrictModel):
    id: OpaqueId
    version: int
    kind: Literal["new_event", "promote_event", "change_event", "cancel_event"]
    state: Literal["pending", "approved", "declined", "withdrawn", "changes_requested", "expired"]
    requester_member: RequesterMember
    source_event_id: OpaqueId | None = None
    source_event_version: int | None = None
    original_occurrence_key: str | None = None
    recurrence_scope: Literal["occurrence", "following", "series"] | None = None
    proposal: Proposal
    requester_note: str | None = None
    decision_note: str | None = None
    created_at: datetime
    updated_at: datetime
    expires_at: datetime
    decided_at: datetime | None = None
    published_event_id: OpaqueId | None = None
    allowed_actions: list[Literal["view", "revise", "withdraw", "decide"]]
