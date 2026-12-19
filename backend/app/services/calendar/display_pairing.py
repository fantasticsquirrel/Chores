from __future__ import annotations

import base64
from datetime import datetime, timedelta
import hashlib
import hmac
import json
import secrets
import string

from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.calendar_display import CalendarDisplay, CalendarDisplayPairing
from app.models.identity import User
from app.schemas.calendar_display import DisplayCapabilities, DisplayPolicy
from app.security.audit import audit
from app.services.calendar.access import fail
from app.services.calendar.display_security import (
    IDLE_LIFETIME,
    approver_has_live_grant,
    challenge_hash,
    issue_credential,
    token_hash,
    user_code_hash,
    utc,
)


PAIRING_LIFETIME = timedelta(minutes=5)
EXCHANGE_LIFETIME = timedelta(minutes=2)
POLL_INTERVAL_SECONDS = 5
_CODE_ALPHABET = string.ascii_uppercase + string.digits


def _require_live_approver(
    session: Session, *, household_id: int | None, approver_user_id: int | None
) -> None:
    if (
        household_id is None
        or approver_user_id is None
        or not approver_has_live_grant(
            session,
            household_id=household_id,
            approver_user_id=approver_user_id,
        )
    ):
        fail("device_revoked", "Display authorization is no longer valid.", 401)


def _code() -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(8))


def policy_hash(policy: DisplayPolicy) -> str:
    payload = json.dumps(
        policy.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(payload.encode()).hexdigest()


def create_pairing(
    session: Session,
    *,
    device_name: str,
    device_challenge: str,
    capabilities: DisplayCapabilities,
    pepper: str,
    now: datetime,
) -> tuple[CalendarDisplayPairing, str]:
    session.execute(
        delete(CalendarDisplayPairing).where(
            CalendarDisplayPairing.expires_at < now - timedelta(days=1)
        ).execution_options(synchronize_session=False)
    )
    for _ in range(5):
        code = _code()
        pairing = CalendarDisplayPairing(
            user_code_hash=user_code_hash(code, pepper),
            challenge_hash=challenge_hash(device_challenge),
            device_name=device_name,
            capabilities_json=capabilities.model_dump_json(),
            status="pending",
            expires_at=now + PAIRING_LIFETIME,
            created_at=now,
        )
        try:
            with session.begin_nested():
                session.add(pairing)
                session.flush()
            return pairing, code
        except IntegrityError:
            continue
    fail("service_unavailable", "Could not allocate a pairing code.", 503)


def lookup_pairing(
    session: Session, *, code: str, pepper: str, now: datetime
) -> CalendarDisplayPairing:
    pairing = session.scalar(
        select(CalendarDisplayPairing).where(
            CalendarDisplayPairing.user_code_hash == user_code_hash(code, pepper)
        )
    )
    if (
        pairing is None
        or pairing.status != "pending"
        or utc(pairing.expires_at) <= now
    ):
        fail("not_found", "Pairing code not found.", 404)
    return pairing


def _derive_exchange_token(
    pairing: CalendarDisplayPairing,
    *,
    pepper: str,
    exchange_expires_at: datetime | None = None,
) -> str:
    expires_at = exchange_expires_at or pairing.exchange_expires_at
    assert expires_at is not None
    payload = "\0".join(
        (
            "calendar-display-exchange-v1",
            pairing.id,
            pairing.challenge_hash,
            utc(expires_at).isoformat(),
        )
    ).encode()
    digest = hmac.new(pepper.encode(), payload, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def approve_pairing(
    session: Session,
    *,
    pairing: CalendarDisplayPairing,
    household_id: int,
    approver_user_id: int,
    expected_challenge: str,
    device_name: str,
    policy: DisplayPolicy,
    pepper: str,
    now: datetime,
) -> CalendarDisplay:
    if pairing.challenge_hash != expected_challenge:
        fail("stale_version", "The device challenge changed.", 409)
    if pairing.household_id != household_id:
        fail("not_found", "Pairing not found.", 404)
    if pairing.preview_policy_hash != policy_hash(policy):
        fail("stale_version", "Preview this display policy before approval.", 409)
    if pairing.status != "pending" or utc(pairing.expires_at) <= now:
        fail("pairing_expired", "Pairing has expired or was already used.", 409)
    _require_live_approver(
        session,
        household_id=household_id,
        approver_user_id=approver_user_id,
    )

    display = CalendarDisplay(
        household_id=household_id,
        approved_by_user_id=approver_user_id,
        name=device_name,
        status="active",
        version=1,
        policy_version=1,
        policy_json=policy.model_dump_json(),
        feed_item_salt=secrets.token_hex(32),
        created_at=now,
        updated_at=now,
    )
    session.add(display)
    session.flush()
    exchange_expires_at = now + EXCHANGE_LIFETIME
    exchange = _derive_exchange_token(
        pairing,
        pepper=pepper,
        exchange_expires_at=exchange_expires_at,
    )
    result = session.execute(
        update(CalendarDisplayPairing)
        .where(
            CalendarDisplayPairing.id == pairing.id,
            CalendarDisplayPairing.status == "pending",
            CalendarDisplayPairing.challenge_hash == expected_challenge,
            CalendarDisplayPairing.expires_at > now,
        )
        .values(
            status="approved",
            approved_at=now,
            approved_by_user_id=approver_user_id,
            household_id=household_id,
            display_id=display.id,
            exchange_expires_at=exchange_expires_at,
            exchange_token_hash=token_hash(
                "calendar-display-exchange-v1", exchange
            ),
        )
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        fail("pairing_expired", "Pairing has expired or was already used.", 409)
    session.expire(pairing)
    session.refresh(pairing)
    audit(
        session,
        "calendar.display.approved",
        actor=session.get(User, approver_user_id),
        details={"display_id": display.id},
    )
    return display


def poll_pairing(
    session: Session,
    *,
    pairing_id: str,
    device_challenge: str,
    pepper: str,
    now: datetime,
) -> tuple[str, CalendarDisplayPairing, str | None]:
    pairing = session.get(CalendarDisplayPairing, pairing_id)
    if (
        pairing is None
        or not secrets.compare_digest(
            pairing.challenge_hash, challenge_hash(device_challenge)
        )
        or utc(pairing.expires_at) <= now
    ):
        fail("pairing_expired", "Pairing has expired.", 409)
    if pairing.status == "pending":
        pairing.last_poll_at = now
        return "pending", pairing, None
    if (
        pairing.status != "approved"
        or pairing.exchange_expires_at is None
        or utc(pairing.exchange_expires_at) <= now
        or pairing.exchange_consumed_at is not None
    ):
        fail("pairing_expired", "Pairing has expired or was already used.", 409)
    _require_live_approver(
        session,
        household_id=pairing.household_id,
        approver_user_id=pairing.approved_by_user_id,
    )
    pairing.last_poll_at = now
    return "approved", pairing, _derive_exchange_token(pairing, pepper=pepper)


def exchange_pairing(
    session: Session,
    *,
    pairing_id: str,
    device_challenge: str,
    exchange_token: str,
    now: datetime,
) -> tuple[CalendarDisplay, str]:
    pairing = session.get(CalendarDisplayPairing, pairing_id)
    if pairing is None or pairing.exchange_consumed_at is not None or pairing.status == "exchanged":
        fail("operation_reused", "Pairing exchange was already used.", 409)
    valid = (
        pairing.status == "approved"
        and secrets.compare_digest(
            pairing.challenge_hash, challenge_hash(device_challenge)
        )
        and pairing.exchange_expires_at is not None
        and utc(pairing.exchange_expires_at) > now
        and pairing.exchange_token_hash is not None
        and secrets.compare_digest(
            pairing.exchange_token_hash,
            token_hash("calendar-display-exchange-v1", exchange_token),
        )
    )
    if not valid or pairing.display_id is None:
        fail("pairing_expired", "Pairing exchange is invalid or expired.", 409)
    _require_live_approver(
        session,
        household_id=pairing.household_id,
        approver_user_id=pairing.approved_by_user_id,
    )
    display = session.get(CalendarDisplay, pairing.display_id)
    if (
        display is None
        or display.status != "active"
        or display.household_id != pairing.household_id
        or display.approved_by_user_id != pairing.approved_by_user_id
    ):
        fail("device_revoked", "Display authorization is no longer valid.", 401)

    credential, hashed = issue_credential(display.id)
    supplied_challenge_hash = challenge_hash(device_challenge)
    supplied_token_hash = token_hash(
        "calendar-display-exchange-v1", exchange_token
    )
    result = session.execute(
        update(CalendarDisplayPairing)
        .where(
            CalendarDisplayPairing.id == pairing.id,
            CalendarDisplayPairing.status == "approved",
            CalendarDisplayPairing.exchange_consumed_at.is_(None),
            CalendarDisplayPairing.exchange_expires_at > now,
            CalendarDisplayPairing.challenge_hash == supplied_challenge_hash,
            CalendarDisplayPairing.exchange_token_hash == supplied_token_hash,
        )
        .values(status="exchanged", exchange_consumed_at=now)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        session.expire(pairing)
        session.refresh(pairing)
        if pairing.exchange_consumed_at is not None or pairing.status == "exchanged":
            fail("operation_reused", "Pairing exchange was already used.", 409)
        fail("pairing_expired", "Pairing exchange is invalid or expired.", 409)
    credential_expires_at = now + IDLE_LIFETIME
    display_result = session.execute(
        update(CalendarDisplay)
        .where(
            CalendarDisplay.id == display.id,
            CalendarDisplay.status == "active",
            CalendarDisplay.revoked_at.is_(None),
        )
        .values(
            credential_hash=hashed,
            credential_expires_at=credential_expires_at,
            updated_at=now,
        )
        .execution_options(synchronize_session=False)
    )
    if display_result.rowcount != 1:
        fail("device_revoked", "Display authorization is no longer valid.", 401)
    session.expire(pairing)
    session.refresh(pairing)
    session.expire(display)
    session.refresh(display)
    return display, credential
