from __future__ import annotations

from datetime import UTC, date, datetime
import hashlib
import json
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.models.calendar_requests import CalendarRequest
from app.services.calendar.requests_types import CalendarRequestError, RequestActor, RequestDecision


def normalize_datetime(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def canonical_value(value: Any) -> Any:
    if isinstance(value, datetime):
        return normalize_datetime(value).isoformat().replace("+00:00", "Z")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, dict):
        return {key: canonical_value(value[key]) for key in sorted(value)}
    if isinstance(value, (list, tuple)):
        return [canonical_value(item) for item in value]
    return value


def canonical_request_hash(payload: dict[str, Any]) -> str:
    encoded = json.dumps(
        canonical_value(payload), sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def proposal_start_at(proposal: dict[str, Any]) -> datetime:
    time_value = proposal.get("time")
    if not isinstance(time_value, dict):
        raise CalendarRequestError("Proposal time is required.")
    raw_start, zone_name = time_value.get("start"), time_value.get("timezone")
    if not isinstance(raw_start, str) or not isinstance(zone_name, str):
        raise CalendarRequestError("Proposal start and timezone are required.")
    try:
        zone = ZoneInfo(zone_name)
        local = (
            datetime.combine(date.fromisoformat(raw_start), datetime.min.time())
            if time_value.get("all_day") is True
            else datetime.fromisoformat(raw_start)
        )
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise CalendarRequestError("Proposal start or timezone is invalid.") from exc
    if local.tzinfo is not None:
        raise CalendarRequestError("Proposal start must be local and offset-free.")
    return local.replace(tzinfo=zone).astimezone(UTC)


def normalize_proposal(proposal: dict[str, Any], actor: RequestActor) -> dict[str, Any]:
    if not isinstance(proposal, dict):
        raise CalendarRequestError("Proposal is required.")
    allowed = {
        "title", "time", "requested_scope", "suggested_member_ids", "duration_minutes",
        "public_description", "needs_ride", "recurrence", "private_fields_present",
    }
    if set(proposal) - allowed:
        raise CalendarRequestError("Proposal contains unsupported fields.")
    title = proposal.get("title")
    if not isinstance(title, str) or not title.strip() or len(title.strip()) > 255:
        raise CalendarRequestError("Proposal title is required and must be at most 255 characters.")
    if proposal.get("requested_scope") not in {"personal", "family", "selected"}:
        raise CalendarRequestError("Proposal scope is invalid.")
    members = proposal.get("suggested_member_ids")
    if not isinstance(members, list) or len(members) > 50 or any(
        not isinstance(item, str) or not item or len(item) > 255 for item in members
    ):
        raise CalendarRequestError("Suggested members are invalid.")
    description = proposal.get("public_description")
    if description is not None and (not isinstance(description, str) or len(description) > 4000):
        raise CalendarRequestError("Public description is invalid.")
    if not isinstance(proposal.get("needs_ride"), bool) or not isinstance(
        proposal.get("private_fields_present"), bool
    ):
        raise CalendarRequestError("Proposal flags are invalid.")
    normalized_members = list(dict.fromkeys(members))
    if actor.member_id not in normalized_members:
        normalized_members.insert(0, actor.member_id)
    normalized = {**proposal, "title": title.strip(), "suggested_member_ids": normalized_members}
    proposal_start_at(normalized)
    return normalized


def normalize_note(value: str | None, *, field: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > 4000:
        raise CalendarRequestError(f"{field} is invalid.")
    return value.strip() or None


def affected_dates(proposal: dict[str, Any]) -> list[str]:
    start = proposal.get("time", {}).get("start")
    return [start[:10]] if isinstance(start, str) and len(start) >= 10 else []


def published_event_write(request: CalendarRequest, decision: RequestDecision) -> dict[str, Any]:
    if decision.published_event is not None:
        event = dict(decision.published_event)
        event.pop("private_notes", None)
        event["reminder_rules"] = []
    else:
        proposal = request.proposal
        members = list(proposal["suggested_member_ids"])
        event = {
            "title": proposal["title"],
            "scope": proposal["requested_scope"],
            "time": proposal["time"],
            "organizer_member_id": request.requester_member_id,
            "viewer_member_ids": members,
            "participants": [{"member_id": value, "role": "required"} for value in members],
            "guests": [],
            "description": proposal.get("public_description"),
            "tags": [], "busy_mode": "busy", "recurrence": proposal.get("recurrence"),
            "transport_legs": [], "resource_reservations": [], "reminder_rules": [],
            "screen_publication": {"mode": "hidden"}, "source_links": [],
        }
    viewers = event.get("viewer_member_ids")
    participants = event.get("participants")
    if not isinstance(viewers, list) or not isinstance(participants, list):
        raise CalendarRequestError("Published event audience is invalid.")
    participant_ids = {
        item.get("member_id") for item in participants if isinstance(item, dict)
    }
    if request.requester_member_id not in viewers:
        viewers.insert(0, request.requester_member_id)
    if request.requester_member_id not in participant_ids:
        participants.insert(0, {"member_id": request.requester_member_id, "role": "required"})
    return event


def instant(value: datetime) -> str:
    return normalize_datetime(value).isoformat().replace("+00:00", "Z")
