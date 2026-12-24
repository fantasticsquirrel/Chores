"""Validation and persistence for session-scoped direct-wake registrations."""

from __future__ import annotations

import base64
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
import hashlib
import json
import re
from typing import Any
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.models import AuthSession, NotificationPreference, User
from app.services.native_push_subscriptions import bound_session_valid

DIRECT_WAKE_PREFIX = "direct_wake:"
WAKE_PLAINTEXT = b"fm-sync-v1"
MAX_REGISTRATIONS_PER_USER = 8
TOPIC_PATH = re.compile(r"/up[A-Za-z0-9]{12}\Z", re.ASCII)
HEX_64 = re.compile(r"[0-9a-f]{64}\Z", re.ASCII)
BASE64URL = re.compile(r"[-_A-Za-z0-9]+\Z", re.ASCII)

SnapshotLoader = Callable[[Session, User, AuthSession, datetime], Any]
WakeSender = Callable[..., int]


class DirectWakeRejected(ValueError):
    """A generic registration rejection safe to map to a public error."""


class DirectWakeUnavailable(RuntimeError):
    """The authoritative snapshot projection is temporarily unavailable."""


class DirectWakeDeliveryError(RuntimeError):
    def __init__(self, status_code: int | None = None) -> None:
        super().__init__("Direct wake provider unavailable.")
        self.status_code = status_code


def snapshot_service_adapter(
    session: Session, user: User, auth: AuthSession, now: datetime
) -> Any:
    from app.services.direct_alerts import build_direct_alert_snapshot

    return build_direct_alert_snapshot(session, user=user, auth_session=auth, now=now)


def decode_base64url(value: str, *, length: int) -> bytes:
    if not BASE64URL.fullmatch(value):
        raise DirectWakeRejected("Invalid direct wake registration.")
    try:
        decoded = base64.b64decode(
            value + "=" * (-len(value) % 4), altchars=b"-_", validate=True
        )
    except (ValueError, TypeError):
        raise DirectWakeRejected("Invalid direct wake registration.") from None
    canonical = base64.urlsafe_b64encode(decoded).rstrip(b"=").decode("ascii")
    if len(decoded) != length or canonical != value:
        raise DirectWakeRejected("Invalid direct wake registration.")
    return decoded


def validate_webpush_keys(p256dh: str, auth_key: str) -> None:
    public = decode_base64url(p256dh, length=65)
    decode_base64url(auth_key, length=16)
    if public[0] != 4:
        raise DirectWakeRejected("Invalid direct wake registration.")
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), public)
    except ValueError:
        raise DirectWakeRejected("Invalid direct wake registration.") from None


def validate_direct_endpoint(endpoint: str, origin: str) -> str:
    try:
        parsed = urlsplit(endpoint)
        port = parsed.port
    except ValueError:
        raise DirectWakeRejected("Invalid direct wake registration.") from None
    if (
        parsed.scheme != "https"
        or f"{parsed.scheme}://{parsed.netloc}" != origin
        or parsed.username is not None
        or parsed.password is not None
        or port is not None
        or parsed.fragment
        or parsed.query != "up=1"
        or TOPIC_PATH.fullmatch(parsed.path) is None
        or endpoint != f"{origin}{parsed.path}?up=1"
    ):
        raise DirectWakeRejected("Invalid direct wake registration.")
    return endpoint


def snapshot_mapping(snapshot: Any) -> Mapping[str, Any]:
    if isinstance(snapshot, Mapping):
        return snapshot
    model_dump = getattr(snapshot, "model_dump", None)
    value = model_dump(mode="python") if callable(model_dump) else None
    if isinstance(value, Mapping):
        return value
    raise DirectWakeUnavailable("Direct snapshot unavailable.")


def validated_projection(
    snapshot: Any,
    *,
    user: User,
    auth: AuthSession,
    binding: str,
    modules: tuple[str, ...],
) -> str:
    value = snapshot_mapping(snapshot)
    enabled, alerts = value.get("enabled"), value.get("alerts")
    if (
        value.get("version") != 1
        or value.get("user_id") != user.id
        or value.get("household_id") != user.household_id
        or value.get("binding") != binding
        or not HEX_64.fullmatch(binding)
        or not isinstance(enabled, list)
        or len(enabled) != len(set(enabled))
        or any(item not in {"calendar", "chores"} for item in enabled)
        or not isinstance(alerts, list)
        or len(alerts) > 256
        or auth.user_id != user.id
        or auth.session_generation != user.session_generation
    ):
        raise DirectWakeRejected("Invalid direct wake registration.")
    projected: list[tuple[str, str, int, int]] = []
    for raw in alerts:
        if not isinstance(raw, Mapping):
            dump = getattr(raw, "model_dump", None)
            raw = dump(mode="python") if callable(dump) else raw
        if not isinstance(raw, Mapping):
            raise DirectWakeUnavailable("Direct snapshot unavailable.")
        key, module = raw.get("key"), raw.get("module")
        due, expires = raw.get("due_ms"), raw.get("expires_ms")
        if (
            not isinstance(key, str)
            or HEX_64.fullmatch(key) is None
            or module not in {"calendar", "chores"}
            or type(due) is not int
            or type(expires) is not int
            or expires < due
        ):
            raise DirectWakeUnavailable("Direct snapshot unavailable.")
        if module in modules:
            projected.append((key, module, due, expires))
    projection = {
        "enabled": sorted(item for item in enabled if item in modules),
        "alerts": sorted(projected),
    }
    encoded = json.dumps(projection, separators=(",", ":"), sort_keys=True).encode()
    return hashlib.sha256(encoded).hexdigest()


def preference_key(auth_id: int) -> str:
    return f"{DIRECT_WAKE_PREFIX}{auth_id}"


def encode_record(record: Mapping[str, Any]) -> str:
    return json.dumps(record, separators=(",", ":"), sort_keys=True)


def parse_record(raw: str) -> dict[str, Any] | None:
    try:
        value = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return None
    required = {
        "v", "endpoint", "p256dh", "auth", "binding", "modules", "user_id",
        "household_id", "session_id", "session_generation", "fingerprint",
        "candidate", "state", "attempts", "retry_after_ms", "claim_ms",
    }
    integer_fields = {
        "user_id", "household_id", "session_id", "session_generation", "attempts",
        "retry_after_ms", "claim_ms",
    }
    if not isinstance(value, dict) or set(value) != required:
        return None
    if (
        value["v"] != 1
        or any(type(value[key]) is not int for key in integer_fields)
        or any(not isinstance(value[key], str) for key in ("endpoint", "p256dh", "auth"))
        or not isinstance(value["binding"], str)
        or HEX_64.fullmatch(value["binding"]) is None
        or not isinstance(value["modules"], list)
        or not value["modules"]
        or len(value["modules"]) != len(set(value["modules"]))
        or any(item not in {"calendar", "chores"} for item in value["modules"])
        or not isinstance(value["fingerprint"], str)
        or HEX_64.fullmatch(value["fingerprint"]) is None
        or (
            value["candidate"] is not None
            and (
                not isinstance(value["candidate"], str)
                or HEX_64.fullmatch(value["candidate"]) is None
            )
        )
        or value["state"] not in {"idle", "processing", "retry", "dead"}
        or value["attempts"] < 0
    ):
        return None
    return value


def direct_wake_key_filter():
    return NotificationPreference.module_key.like("direct\\_wake:%", escape="\\")


def clean_user_registrations(
    session: Session, user: User, now: datetime, keep_key: str
) -> None:
    rows = list(session.scalars(
        select(NotificationPreference).where(
            NotificationPreference.user_id == user.id, direct_wake_key_filter()
        ).order_by(NotificationPreference.updated_at.desc(), NotificationPreference.module_key)
    ).all())
    valid: list[NotificationPreference] = []
    for row in rows:
        record = parse_record(row.settings_json)
        auth = session.get(AuthSession, record["session_id"]) if record else None
        if (
            record is None
            or row.module_key != preference_key(record["session_id"])
            or record["user_id"] != user.id
            or record["household_id"] != user.household_id
            or not bound_session_valid(session, auth, user, now)
        ):
            session.delete(row)
        else:
            valid.append(row)
    for row in valid[MAX_REGISTRATIONS_PER_USER - 1:]:
        if row.module_key != keep_key:
            session.delete(row)


def register_direct_wake(
    session: Session, *, user: User, auth: AuthSession, endpoint: str, p256dh: str,
    auth_key: str, binding: str, modules: tuple[str, ...], origin: str,
    snapshot_loader: SnapshotLoader | None = None, now: datetime | None = None,
) -> NotificationPreference:
    current = now or datetime.now(UTC)
    loader = snapshot_loader or snapshot_service_adapter
    if not bound_session_valid(session, auth, user, current):
        raise DirectWakeRejected("Invalid direct wake registration.")
    validate_direct_endpoint(endpoint, origin)
    validate_webpush_keys(p256dh, auth_key)
    if not modules or len(modules) != len(set(modules)) or any(
        item not in {"calendar", "chores"} for item in modules
    ):
        raise DirectWakeRejected("Invalid direct wake registration.")
    try:
        snapshot = loader(session, user, auth, current)
        fingerprint = validated_projection(
            snapshot, user=user, auth=auth, binding=binding, modules=modules
        )
        enabled = snapshot_mapping(snapshot).get("enabled", [])
    except DirectWakeRejected:
        raise
    except Exception:
        raise DirectWakeUnavailable("Direct snapshot unavailable.") from None
    if any(module not in enabled for module in modules):
        raise DirectWakeRejected("Invalid direct wake registration.")
    key = preference_key(auth.id)
    clean_user_registrations(session, user, current, key)
    record = {
        "v": 1, "endpoint": endpoint, "p256dh": p256dh, "auth": auth_key,
        "binding": binding, "modules": list(modules), "user_id": user.id,
        "household_id": user.household_id, "session_id": auth.id,
        "session_generation": user.session_generation, "fingerprint": fingerprint,
        "candidate": None, "state": "idle", "attempts": 0,
        "retry_after_ms": 0, "claim_ms": 0,
    }
    row = session.get(NotificationPreference, (user.id, key))
    if row is None:
        row = NotificationPreference(
            user_id=user.id, module_key=key, settings_json=encode_record(record),
            updated_at=current,
        )
        session.add(row)
    else:
        row.settings_json, row.updated_at = encode_record(record), current
    session.flush()
    return row


def direct_wake_registered(
    session: Session, *, user: User, auth: AuthSession, origin: str | None
) -> bool:
    """Return status without deleting, flushing, committing, or changing settings."""
    if origin is None:
        return False
    row = session.get(NotificationPreference, (user.id, preference_key(auth.id)))
    record = parse_record(row.settings_json) if row else None
    try:
        valid = bool(
            record
            and record["user_id"] == user.id
            and record["household_id"] == user.household_id
            and record["session_id"] == auth.id
            and record["session_generation"] == user.session_generation
            and bound_session_valid(session, auth, user, datetime.now(UTC))
        )
        if valid:
            validate_direct_endpoint(record["endpoint"], origin)
            validate_webpush_keys(record["p256dh"], record["auth"])
            return True
    except DirectWakeRejected:
        pass
    return False


def delete_direct_wake(session: Session, *, user: User, auth: AuthSession) -> None:
    session.execute(delete(NotificationPreference).where(
        NotificationPreference.user_id == user.id,
        NotificationPreference.module_key == preference_key(auth.id),
    ))


def registration_valid(
    session: Session, row: NotificationPreference, record: dict[str, Any],
    now: datetime, origin: str,
) -> tuple[User, AuthSession] | None:
    user = session.get(User, record["user_id"])
    auth = session.get(AuthSession, record["session_id"])
    try:
        if (
            user and auth and user.active and row.user_id == user.id
            and row.module_key == preference_key(auth.id)
            and user.household_id == record["household_id"]
            and user.session_generation == record["session_generation"]
            and bound_session_valid(session, auth, user, now)
        ):
            validate_direct_endpoint(record["endpoint"], origin)
            validate_webpush_keys(record["p256dh"], record["auth"])
            return user, auth
    except DirectWakeRejected:
        pass
    return None
