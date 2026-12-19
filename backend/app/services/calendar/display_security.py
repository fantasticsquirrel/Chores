from __future__ import annotations

from datetime import UTC, datetime, timedelta
import base64
import hashlib
import secrets

from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.models.calendar_display import (
    CalendarDisplay,
    CalendarDisplayRateAttempt,
)
from app.models.enums import UserRole
from app.models.identity import User
from app.modules import MODULE_CALENDAR
from app.services.calendar.access import fail
from app.services.modules import ModuleService


DEVICE_COOKIE_NAME = "calendar_display_device"
DEVICE_CREDENTIAL_HEADER = "X-Calendar-Display-Credential"
DEVICE_TRANSPORT_HEADER = "X-Calendar-Display-Transport"
DEVICE_COOKIE_PATH = "/chore-api/calendar/display"
IDLE_LIFETIME = timedelta(days=30)
PREVIOUS_CREDENTIAL_GRACE = timedelta(seconds=90)


def utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def domain_hash(domain: str, *values: str) -> str:
    payload = "\0".join((domain, *values)).encode()
    return hashlib.sha256(payload).hexdigest()


def challenge_hash(challenge: str) -> str:
    digest = hashlib.sha256(
        f"calendar-display-challenge-v1\0{challenge}".encode()
    ).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def user_code_hash(code: str, pepper: str) -> str:
    return domain_hash("calendar-display-user-code-v1", pepper, code)


def token_hash(domain: str, token: str) -> str:
    return domain_hash(domain, token)


def credential_hash(display_id: str, secret: str) -> str:
    return domain_hash("calendar-display-credential-v1", display_id, secret)


def issue_credential(display_id: str) -> tuple[str, str]:
    secret = secrets.token_urlsafe(32)
    return f"{display_id}.{secret}", credential_hash(display_id, secret)


def parse_credential(value: str | None) -> tuple[str, str] | None:
    if not value or value.count(".") != 1:
        return None
    display_id, secret = value.split(".", 1)
    if not display_id or not 32 <= len(secret) <= 128:
        return None
    return display_id, secret


def credential_from_transport(
    *, cookie_value: str | None, header_value: str | None
) -> tuple[str, str]:
    if cookie_value and header_value:
        fail("not_authenticated", "Conflicting display credentials.", 401)
    value = header_value or cookie_value
    parsed = parse_credential(value)
    if parsed is None:
        fail("not_authenticated", "Display credential required.", 401)
    transport = "native" if header_value else "web"
    return value, transport


def enforce_rate_limit(
    session: Session,
    *,
    bucket: str,
    raw_key: str,
    pepper: str,
    limit: int,
    window: timedelta,
    now: datetime,
) -> None:
    session.execute(
        delete(CalendarDisplayRateAttempt).where(
            CalendarDisplayRateAttempt.created_at < now - timedelta(days=1)
        ).execution_options(synchronize_session=False)
    )
    key = domain_hash("calendar-display-rate-v1", pepper, bucket, raw_key)
    cutoff = now - window
    attempts = session.scalar(
        select(func.count(CalendarDisplayRateAttempt.id)).where(
            CalendarDisplayRateAttempt.bucket == bucket,
            CalendarDisplayRateAttempt.key_hash == key,
            CalendarDisplayRateAttempt.created_at >= cutoff,
        )
    )
    if int(attempts or 0) >= limit:
        retry = max(1, int(window.total_seconds()))
        fail(
            "rate_limited",
            "Too many display requests. Try again later.",
            429,
            retry_after_seconds=retry,
        )
    session.add(
        CalendarDisplayRateAttempt(
            bucket=bucket, key_hash=key, created_at=now
        )
    )


def approver_has_live_grant(
    session: Session, *, household_id: int, approver_user_id: int
) -> bool:
    # Pair/exchange requests may reuse a session whose identity map already
    # contains the approver. Re-read the row before granting device authority.
    approver = session.get(User, approver_user_id, populate_existing=True)
    if (
        approver is None
        or not approver.active
        or approver.role not in {UserRole.PARENT_ADMIN, UserRole.PARENT}
        or approver.household_id != household_id
    ):
        return False
    return ModuleService().can_access_module(
        session, approver, MODULE_CALENDAR, manage=True
    )


def _grant_is_current(session: Session, display: CalendarDisplay) -> bool:
    return approver_has_live_grant(
        session,
        household_id=display.household_id,
        approver_user_id=display.approved_by_user_id,
    )


def authorize_and_rotate(
    session: Session,
    *,
    requested_display_id: str,
    credential: str,
    now: datetime,
) -> tuple[CalendarDisplay, str]:
    parsed = parse_credential(credential)
    if parsed is None or parsed[0] != requested_display_id:
        fail("device_revoked", "Display authorization is no longer valid.", 401)
    display = session.get(CalendarDisplay, requested_display_id)
    if display is None:
        fail("device_revoked", "Display authorization is no longer valid.", 401)
    expired = (
        display.credential_expires_at is None
        or utc(display.credential_expires_at) <= now
        or (
            display.last_contact_at is not None
            and utc(display.last_contact_at) + IDLE_LIFETIME <= now
        )
    )
    if display.status != "active" or display.revoked_at is not None or expired:
        fail("device_revoked", "Display authorization is no longer valid.", 401)
    if not _grant_is_current(session, display):
        fail("device_revoked", "Display authorization is no longer valid.", 401)

    supplied = credential_hash(display.id, parsed[1])
    current = display.credential_hash is not None and secrets.compare_digest(
        supplied, display.credential_hash
    )
    previous = (
        display.previous_credential_hash is not None
        and display.previous_credential_expires_at is not None
        and utc(display.previous_credential_expires_at) > now
        and secrets.compare_digest(supplied, display.previous_credential_hash)
    )
    if not current and not previous:
        fail("device_revoked", "Display authorization is no longer valid.", 401)

    replacement, replacement_hash = issue_credential(display.id)
    result = session.execute(
        update(CalendarDisplay)
        .where(
            CalendarDisplay.id == display.id,
            CalendarDisplay.status == "active",
            CalendarDisplay.revoked_at.is_(None),
            CalendarDisplay.credential_expires_at > now,
            or_(
                CalendarDisplay.last_contact_at.is_(None),
                CalendarDisplay.last_contact_at > now - IDLE_LIFETIME,
            ),
            or_(
                CalendarDisplay.credential_hash == supplied,
                and_(
                    CalendarDisplay.previous_credential_hash == supplied,
                    CalendarDisplay.previous_credential_expires_at > now,
                ),
            ),
        )
        .values(
            previous_credential_hash=CalendarDisplay.credential_hash,
            previous_credential_expires_at=now + PREVIOUS_CREDENTIAL_GRACE,
            credential_hash=replacement_hash,
            last_contact_at=now,
            credential_expires_at=now + IDLE_LIFETIME,
            updated_at=now,
        )
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        fail("device_revoked", "Display authorization is no longer valid.", 401)
    session.expire(display)
    session.refresh(display)
    return display, replacement


def revoke_device(display: CalendarDisplay, *, now: datetime) -> None:
    display.status = "revoked"
    display.revoked_at = now
    display.credential_hash = None
    display.previous_credential_hash = None
    display.previous_credential_expires_at = None
    display.credential_expires_at = None
    display.version += 1
    display.updated_at = now
