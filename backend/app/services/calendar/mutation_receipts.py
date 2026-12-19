from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
import hashlib
import json
from typing import Any, Mapping

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMutationReceipt
from app.services.calendar.access import fail


@dataclass(frozen=True)
class IdempotencyClaim:
    receipt: CalendarMutationReceipt
    replayed: bool
    response: dict[str, Any] | None = None


def canonical_request_hash(payload: Mapping[str, Any] | Any) -> str:
    if hasattr(payload, "model_dump"):
        payload = payload.model_dump(mode="json", exclude_none=False)
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    return hashlib.sha256(encoded).hexdigest()


def claim_idempotency_key(
    session: Session,
    *,
    household_id: int,
    actor_user_id: int,
    action: str,
    operation_id: str,
    request_hash: str,
) -> IdempotencyClaim:
    existing = session.scalar(
        select(CalendarMutationReceipt).where(
            CalendarMutationReceipt.household_id == household_id,
            CalendarMutationReceipt.actor_user_id == actor_user_id,
            CalendarMutationReceipt.action == action,
            CalendarMutationReceipt.operation_id == operation_id,
        )
    )
    if existing is not None:
        if existing.request_hash != request_hash:
            fail("operation_reused", "Operation ID was already used for a different request.", 409)
        if existing.state != "completed" or existing.response_json is None:
            fail("conflict_changed", "This operation is already in progress.", 409)
        try:
            body = json.loads(existing.response_json)
        except ValueError:
            fail("service_unavailable", "Stored operation result is invalid.", 503)
        return IdempotencyClaim(existing, True, body)

    receipt = CalendarMutationReceipt(
        household_id=household_id,
        actor_user_id=actor_user_id,
        action=action,
        operation_id=operation_id,
        request_hash=request_hash,
        state="pending",
    )
    connection = session.connection()
    if connection.dialect.name == "sqlite":
        raw_connection = connection.connection.driver_connection
        if not raw_connection.in_transaction:
            # pysqlite does not physically BEGIN for the SELECT above. Without
            # an outer transaction, releasing the first SAVEPOINT commits the
            # pending receipt and a later request rollback cannot release the
            # operation key.
            connection.exec_driver_sql("BEGIN")
    try:
        with session.begin_nested():
            session.add(receipt)
            session.flush()
    except IntegrityError:
        # A concurrent SQLite writer won the unique operation key. Re-read its
        # state; never run the mutation twice or rely on row locks.
        existing = session.scalar(
            select(CalendarMutationReceipt).where(
                CalendarMutationReceipt.household_id == household_id,
                CalendarMutationReceipt.actor_user_id == actor_user_id,
                CalendarMutationReceipt.action == action,
                CalendarMutationReceipt.operation_id == operation_id,
            )
        )
        if existing is None or existing.request_hash != request_hash:
            fail("operation_reused", "Operation ID was already used.", 409)
        fail("conflict_changed", "This operation is already in progress.", 409)
    return IdempotencyClaim(receipt, False)


def finish_idempotency_key(
    session: Session,
    *,
    claim: IdempotencyClaim,
    status_code: int,
    response_body: Mapping[str, Any],
) -> None:
    if claim.replayed:
        return
    claim.receipt.state = "completed"
    claim.receipt.status_code = status_code
    claim.receipt.response_json = json.dumps(response_body, sort_keys=True, separators=(",", ":"))
    claim.receipt.completed_at = datetime.now(UTC)
    session.flush()



__all__ = ["IdempotencyClaim", "canonical_request_hash", "claim_idempotency_key", "finish_idempotency_key"]
