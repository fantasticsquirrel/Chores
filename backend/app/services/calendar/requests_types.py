from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from app.models.calendar_requests import CalendarRequest


class CalendarRequestError(Exception):
    code = "validation_error"
    status_code = 422

    def __init__(
        self,
        message: str,
        *,
        current_version: int | None = None,
        extra: dict[str, Any] | None = None,
    ):
        super().__init__(message)
        self.message = message
        self.current_version = current_version
        self.extra = extra or {}


class RequestNotFound(CalendarRequestError):
    code = "not_found"
    status_code = 404


class RequestForbidden(CalendarRequestError):
    code = "forbidden"
    status_code = 403


class StaleRequestVersion(CalendarRequestError):
    code = "stale_version"
    status_code = 409


class OperationReused(CalendarRequestError):
    code = "operation_reused"
    status_code = 409


class OperationInProgress(CalendarRequestError):
    code = "conflict_changed"
    status_code = 409


class ConflictApprovalRequired(CalendarRequestError):
    code = "conflict_ack_required"
    status_code = 409


class ConflictChanged(CalendarRequestError):
    code = "conflict_changed"
    status_code = 409


@dataclass(frozen=True)
class RequestActor:
    household_id: int
    user_id: int
    role: str
    member_id: str
    display_name: str
    accent: str
    can_manage: bool = True

    @property
    def is_parent(self) -> bool:
        return self.role in {"PARENT", "PARENT_ADMIN"}


@dataclass(frozen=True)
class RequestDecision:
    decision: Literal["approve", "edit_and_approve", "suggest_change", "decline"]
    source_event_expected_version: int | None = None
    published_event: dict[str, Any] | None = None
    decision_note: str | None = None
    conflict_acknowledgement_token: str | None = None


@dataclass(frozen=True)
class Publication:
    event_id: str
    packed_event: dict[str, Any]
    event_record: Any


@dataclass(frozen=True)
class RequestMutation:
    request: CalendarRequest
    operation_id: str
    replayed: bool
    affected_dates: list[str]
    published_event: dict[str, Any] | None = None


@dataclass(frozen=True)
class RequestPage:
    items: list[CalendarRequest]
    next_cursor: str | None


PublishEvent = Callable[[dict[str, Any], str | None, int | None, str | None], Publication]
RecordNotice = Callable[[CalendarRequest, str, Any | None], None]


__all__ = [
    "CalendarRequestError",
    "ConflictApprovalRequired",
    "ConflictChanged",
    "OperationInProgress",
    "OperationReused",
    "Publication",
    "PublishEvent",
    "RecordNotice",
    "RequestActor",
    "RequestDecision",
    "RequestForbidden",
    "RequestMutation",
    "RequestNotFound",
    "RequestPage",
    "StaleRequestVersion",
]
