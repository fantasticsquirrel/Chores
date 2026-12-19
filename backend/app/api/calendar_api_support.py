from __future__ import annotations

from datetime import UTC, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy.orm import Session

from app.models.identity import User
from app.services.calendar.access import fail, pack_event, require_event_manage, require_event_view
from app.services.calendar.read import fetch_household_occurrences, find_event_occurrence, get_event_for_household, pack_occurrence
from app.services.calendar.writing import canonical_request_hash, claim_idempotency_key, finish_idempotency_key


def affected_dates(event) -> list[str]:
    return [event.start_utc.date().isoformat()]


def claim_operation(
    session: Session,
    actor: User,
    action: str,
    operation_id: str,
    payload: Any,
    *,
    resource_id: str | None = None,
):
    request_payload = (
        payload.model_dump(mode="json", exclude_none=False)
        if hasattr(payload, "model_dump")
        else payload
    )
    return claim_idempotency_key(
        session,
        household_id=actor.household_id,
        actor_user_id=actor.id,
        action=action,
        operation_id=operation_id,
        request_hash=canonical_request_hash(
            {"resource_id": resource_id, "payload": request_payload}
        ),
    )


def complete_operation(session: Session, claim, body: dict, status_code: int = 200) -> dict:
    finish_idempotency_key(
        session, claim=claim, status_code=status_code, response_body=body
    )
    session.commit()
    return body


def replay_event_operation(
    session: Session,
    actor: User,
    claim,
    *,
    manage: bool = True,
    addressed_event_id: str | None = None,
) -> dict:
    body = claim.response or {}
    result = body.get("result") if isinstance(body, dict) else None
    event_id = None
    if isinstance(result, dict):
        packed = result.get("event")
        if isinstance(packed, dict):
            event_id = packed.get("id")
        event_id = event_id or result.get("event_id")
    if not isinstance(event_id, str):
        fail("service_unavailable", "Stored Calendar operation result is invalid.", 503)
    if addressed_event_id is not None:
        addressed = get_event_for_household(
            session,
            household_id=actor.household_id,
            event_id=addressed_event_id,
            include_deleted=True,
        )
        (require_event_manage if manage else require_event_view)(
            session, event=addressed, actor=actor
        )
    event = get_event_for_household(
        session,
        household_id=actor.household_id,
        event_id=event_id,
        include_deleted=True,
    )
    (require_event_manage if manage else require_event_view)(
        session, event=event, actor=actor
    )
    fresh_result = dict(result)
    if isinstance(result.get("event"), dict):
        fresh_result["event"] = pack_event(session, event=event, actor=actor)
    stored_occurrence = result.get("occurrence")
    if isinstance(stored_occurrence, dict):
        occurrence_key = stored_occurrence.get("original_occurrence_key")
        if isinstance(occurrence_key, str):
            occurrence = find_event_occurrence(
                session, event=event, original_occurrence_key=occurrence_key
            )
            fresh_result["occurrence"] = pack_occurrence(
                session, event=event, occurrence=occurrence, actor=actor
            )
    return {**body, "result": fresh_result, "replayed": True}


def parse_zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        fail("validation_error", "Use a recognized IANA time zone.", 422)


def event_mutation(
    event,
    actor: User,
    session: Session,
    operation_id: str,
    *,
    replayed: bool = False,
    original_occurrence_key: str | None = None,
) -> dict:
    if original_occurrence_key is not None:
        occurrence = find_event_occurrence(
            session,
            event=event,
            original_occurrence_key=original_occurrence_key,
        )
    else:
        occurrences = fetch_household_occurrences(
            session,
            household_id=actor.household_id,
            range_start=event.start_utc.replace(tzinfo=event.start_utc.tzinfo or UTC) - timedelta(days=1),
            range_end=event.end_utc.replace(tzinfo=event.end_utc.tzinfo or UTC) + timedelta(days=1),
            exclude_event_id=None,
            limit=10,
        )
        occurrence = next((item for item in occurrences if item.event_id == event.id), None)
    return {
        "result": {
            "event": pack_event(
                session,
                event=event,
                actor=actor,
                original_occurrence_key=original_occurrence_key,
            ),
            **(
                {"occurrence": pack_occurrence(session, event=event, occurrence=occurrence, actor=actor)}
                if occurrence is not None
                else {}
            ),
        },
        "operation_id": operation_id,
        "replayed": replayed,
        "affected_dates": affected_dates(event),
    }



__all__ = ["affected_dates", "claim_operation", "complete_operation", "event_mutation", "parse_zone", "replay_event_operation"]
