from __future__ import annotations

from datetime import UTC, date, datetime
import hashlib
import json
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMember
from app.models.calendar_display import CalendarDisplay, CalendarDisplayOperation
from app.models.identity import Household, User
from app.modules import MODULE_CHORES
from app.schemas.calendar_display import CalendarDisplayResponse, DisplayPolicy
from app.security.audit import audit
from app.services.calendar.access import fail
from app.services.calendar.display_security import utc
from app.services.modules import ModuleService


def canonical_hash(value: Any) -> str:
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode()).hexdigest()


def validate_policy_members(
    session: Session,
    *,
    household_id: int,
    policy: DisplayPolicy,
    actor: User | None = None,
    today: date | None = None,
) -> None:
    if (
        "chore_counts" in policy.layers
        and (
            actor is None
            or actor.household_id != household_id
            or not ModuleService().can_access_module(
                session, actor, MODULE_CHORES, manage=False
            )
        )
    ):
        fail("forbidden", "Chore counts are not available to this display.", 403)
    if not policy.member_ids:
        return
    household = session.get(Household, household_id)
    if household is None:
        fail("not_found", "Household not found.", 404)
    current = today or datetime.now(UTC).astimezone(ZoneInfo(household.timezone)).date()
    found = set(
        session.scalars(
            select(CalendarMember.id).where(
                CalendarMember.household_id == household_id,
                CalendarMember.id.in_(policy.member_ids),
                or_(
                    CalendarMember.active_from.is_(None),
                    CalendarMember.active_from <= current,
                ),
                or_(
                    CalendarMember.active_until.is_(None),
                    CalendarMember.active_until > current,
                ),
            )
        )
    )
    if found != set(policy.member_ids):
        fail("validation_error", "Display policy contains an inactive member.", 422)


def pack_display(display: CalendarDisplay, *, now: datetime | None = None) -> dict[str, Any]:
    current = now or datetime.now(UTC)
    status = display.status
    if (
        status == "active"
        and display.credential_expires_at is not None
        and utc(display.credential_expires_at) <= current
    ):
        status = "stale"
    return CalendarDisplayResponse(
        id=display.id,
        version=display.version,
        name=display.name,
        status=status,
        policy=DisplayPolicy.model_validate_json(display.policy_json),
        policy_version=display.policy_version,
        last_contact_at=(utc(display.last_contact_at) if display.last_contact_at else None),
        credential_expires_at=(
            utc(display.credential_expires_at)
            if display.credential_expires_at
            else None
        ),
    ).model_dump(mode="json")


def list_displays(
    session: Session, *, actor: User, now: datetime
) -> list[dict[str, Any]]:
    rows = session.scalars(
        select(CalendarDisplay)
        .where(CalendarDisplay.household_id == actor.household_id)
        .order_by(CalendarDisplay.created_at, CalendarDisplay.id)
    )
    return [pack_display(row, now=now) for row in rows]


def claim_operation(
    session: Session,
    *,
    actor: User,
    action: str,
    operation_id: str,
    request_payload: Any,
) -> tuple[CalendarDisplayOperation, dict[str, Any] | None]:
    requested_hash = canonical_hash(request_payload)
    existing = session.scalar(
        select(CalendarDisplayOperation).where(
            CalendarDisplayOperation.user_id == actor.id,
            CalendarDisplayOperation.action == action,
            CalendarDisplayOperation.operation_id == operation_id,
        )
    )
    if existing is not None:
        if existing.request_hash != requested_hash:
            fail("operation_reused", "Operation ID was reused with different input.", 409)
        return existing, json.loads(existing.response_json)
    receipt = CalendarDisplayOperation(
        user_id=actor.id,
        action=action,
        operation_id=operation_id,
        request_hash=requested_hash,
        response_json="",
    )
    try:
        with session.begin_nested():
            session.add(receipt)
            session.flush()
    except IntegrityError:
        existing = session.scalar(
            select(CalendarDisplayOperation).where(
                CalendarDisplayOperation.user_id == actor.id,
                CalendarDisplayOperation.action == action,
                CalendarDisplayOperation.operation_id == operation_id,
            )
        )
        if existing is None or existing.request_hash != requested_hash:
            fail("operation_reused", "Operation ID was reused.", 409)
        if not existing.response_json:
            fail("operation_reused", "Operation is already in progress.", 409)
        return existing, json.loads(existing.response_json)
    return receipt, None


def finish_operation(
    receipt: CalendarDisplayOperation, response: dict[str, Any]
) -> None:
    receipt.response_json = json.dumps(response, sort_keys=True, separators=(",", ":"))


def get_managed_display(
    session: Session, *, actor: User, display_id: str
) -> CalendarDisplay:
    display = session.scalar(
        select(CalendarDisplay).where(
            CalendarDisplay.id == display_id,
            CalendarDisplay.household_id == actor.household_id,
        )
    )
    if display is None:
        fail("not_found", "Display not found.", 404)
    return display


def update_display(
    session: Session,
    *,
    actor: User,
    display_id: str,
    expected_version: int,
    name: str | None,
    policy: DisplayPolicy | None,
    now: datetime,
) -> CalendarDisplay:
    display = get_managed_display(session, actor=actor, display_id=display_id)
    if display.version != expected_version:
        fail(
            "stale_version",
            "Display changed since it was loaded.",
            409,
            current_version=display.version,
        )
    if policy is not None:
        validate_policy_members(
            session, household_id=actor.household_id, policy=policy, actor=actor
        )
    values: dict[str, Any] = {
        "version": CalendarDisplay.version + 1,
        "updated_at": now,
    }
    if name is not None:
        values["name"] = name
    if policy is not None:
        values["policy_json"] = policy.model_dump_json()
        values["policy_version"] = CalendarDisplay.policy_version + 1
    result = session.execute(
        update(CalendarDisplay)
        .where(
            CalendarDisplay.id == display_id,
            CalendarDisplay.household_id == actor.household_id,
            CalendarDisplay.version == expected_version,
        )
        .values(**values)
    )
    if result.rowcount != 1:
        fail("stale_version", "Display changed since it was loaded.", 409)
    session.flush()
    changed = get_managed_display(session, actor=actor, display_id=display_id)
    audit(
        session,
        "calendar.display.updated",
        actor=actor,
        details={"display_id": changed.id},
    )
    return changed


def revoke_managed_display(
    session: Session,
    *,
    actor: User,
    display_id: str,
    expected_version: int,
    now: datetime,
) -> CalendarDisplay:
    display = get_managed_display(session, actor=actor, display_id=display_id)
    if display.version != expected_version:
        fail(
            "stale_version",
            "Display changed since it was loaded.",
            409,
            current_version=display.version,
        )
    if display.status == "revoked":
        return display
    result = session.execute(
        update(CalendarDisplay)
        .where(
            CalendarDisplay.id == display_id,
            CalendarDisplay.household_id == actor.household_id,
            CalendarDisplay.version == expected_version,
            CalendarDisplay.status == "active",
        )
        .values(
            status="revoked",
            revoked_at=now,
            credential_hash=None,
            previous_credential_hash=None,
            previous_credential_expires_at=None,
            credential_expires_at=None,
            version=CalendarDisplay.version + 1,
            updated_at=now,
        )
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        fail("stale_version", "Display changed since it was loaded.", 409)
    session.expire(display)
    session.refresh(display)
    audit(
        session,
        "calendar.display.revoked",
        actor=actor,
        details={"display_id": display.id},
    )
    return display


def record_device_unpair(session: Session, *, display: CalendarDisplay) -> None:
    audit(
        session,
        "calendar.display.unpaired",
        household_id=display.household_id,
        details={"display_id": display.id},
    )
