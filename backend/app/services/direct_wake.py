"""Stable public API for optional Android direct-wake registration and delivery."""

from __future__ import annotations

from datetime import datetime
from sqlalchemy.orm import Session

from app.models import AuthSession, NotificationPreference, User
from app.services.direct_wake_core import (
    DIRECT_WAKE_PREFIX, WAKE_PLAINTEXT, DirectWakeDeliveryError, DirectWakeRejected,
    DirectWakeUnavailable,
    SnapshotLoader, WakeSender, delete_direct_wake, direct_wake_registered,
    register_direct_wake as register_direct_wake_core, snapshot_service_adapter,
    validate_direct_endpoint, validate_webpush_keys,
)
from app.services.direct_wake_delivery import (
    process_direct_wake_deliveries as process_direct_wake_deliveries_core,
    send_encrypted_wake,
)

_send_encrypted_wake = send_encrypted_wake


def register_direct_wake(
    session: Session, *, user: User, auth: AuthSession, endpoint: str, p256dh: str,
    auth_key: str, binding: str, modules: tuple[str, ...], origin: str,
    snapshot_loader: SnapshotLoader | None = None, now: datetime | None = None,
) -> NotificationPreference:
    return register_direct_wake_core(
        session, user=user, auth=auth, endpoint=endpoint, p256dh=p256dh,
        auth_key=auth_key, binding=binding, modules=modules, origin=origin,
        snapshot_loader=snapshot_loader or snapshot_service_adapter, now=now,
    )


def process_direct_wake_deliveries(
    *, limit: int = 50, now: datetime | None = None,
    snapshot_loader: SnapshotLoader | None = None, sender: WakeSender | None = None,
) -> dict[str, int]:
    return process_direct_wake_deliveries_core(
        limit=limit, now=now, snapshot_loader=snapshot_loader or snapshot_service_adapter,
        sender=sender or _send_encrypted_wake,
    )


__all__ = [
    "DIRECT_WAKE_PREFIX", "DirectWakeDeliveryError", "DirectWakeRejected",
    "DirectWakeUnavailable",
    "WAKE_PLAINTEXT", "delete_direct_wake", "direct_wake_registered",
    "process_direct_wake_deliveries", "register_direct_wake",
    "send_encrypted_wake", "snapshot_service_adapter", "validate_direct_endpoint",
    "validate_webpush_keys",
]
