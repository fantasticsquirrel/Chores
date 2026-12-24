"""Bounded encrypted delivery worker for direct-wake registrations."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select, update

from app.config import get_settings
from app.models import NotificationPreference
from app.services.direct_wake_core import (
    DirectWakeDeliveryError,
    DirectWakeRejected,
    SnapshotLoader,
    WAKE_PLAINTEXT,
    WakeSender,
    direct_wake_key_filter,
    encode_record,
    parse_record,
    registration_valid,
    snapshot_service_adapter,
    validate_direct_endpoint,
    validate_webpush_keys,
    validated_projection,
)

MAX_WORKER_BATCH = 100
MAX_SEND_ATTEMPTS = 3
DELIVERY_TIMEOUT_SECONDS = 5
CLAIM_LEASE = timedelta(minutes=5)


def send_encrypted_wake(
    *, endpoint: str, p256dh: str, auth: str, plaintext: bytes = WAKE_PLAINTEXT
) -> int:
    origin = get_settings().direct_wake_origin
    if origin is None:
        raise DirectWakeDeliveryError()
    validate_direct_endpoint(endpoint, origin)
    validate_webpush_keys(p256dh, auth)
    try:
        import requests
        from pywebpush import WebPusher

        encoded = WebPusher({
            "endpoint": endpoint,
            "keys": {"p256dh": p256dh, "auth": auth},
        }).encode(plaintext, content_encoding="aes128gcm")
        client = requests.Session()
        client.trust_env = False
        client.proxies.clear()
        with client.post(
            endpoint,
            data=encoded["body"],
            headers={
                "Content-Type": "application/octet-stream",
                "Content-Encoding": "aes128gcm",
                "X-UnifiedPush": "1",
                "TTL": "60",
            },
            timeout=(3, DELIVERY_TIMEOUT_SECONDS),
            allow_redirects=False,
            stream=True,
        ) as response:
            consumed = 0
            for chunk in response.iter_content(chunk_size=1024):
                consumed += len(chunk)
                if consumed > 4096:
                    raise DirectWakeDeliveryError(response.status_code)
            if not 200 <= response.status_code < 300:
                raise DirectWakeDeliveryError(response.status_code)
            return response.status_code
    except DirectWakeDeliveryError:
        raise
    except Exception:
        raise DirectWakeDeliveryError() from None


def compare_and_swap(session, user_id, module_key, expected, replacement, updated_at):
    return session.execute(
        update(NotificationPreference).where(
            NotificationPreference.user_id == user_id,
            NotificationPreference.module_key == module_key,
            NotificationPreference.settings_json == expected,
        ).values(settings_json=replacement, updated_at=updated_at),
        execution_options={"synchronize_session": False},
    ).rowcount == 1


def compare_and_delete(session, user_id, module_key, expected):
    return session.execute(delete(NotificationPreference).where(
        NotificationPreference.user_id == user_id,
        NotificationPreference.module_key == module_key,
        NotificationPreference.settings_json == expected,
    )).rowcount == 1


def count_cas(counts: dict[str, int], success: bool, outcome: str) -> None:
    key = outcome if success else "stale"
    counts[key] = counts.get(key, 0) + 1


def process_direct_wake_deliveries(
    *, limit: int = 50, now: datetime | None = None,
    snapshot_loader: SnapshotLoader = snapshot_service_adapter,
    sender: WakeSender = send_encrypted_wake,
) -> dict[str, int]:
    settings, current = get_settings(), now or datetime.now(UTC)
    origin = settings.direct_wake_origin
    if origin is None or limit <= 0:
        return {}
    from app.db import get_session_factory

    current_ms = int(current.timestamp() * 1000)
    counts: dict[str, int] = {}
    with get_session_factory(settings.database_url)() as session:
        keys = list(session.execute(
            select(NotificationPreference.user_id, NotificationPreference.module_key)
            .where(direct_wake_key_filter())
            .order_by(
                NotificationPreference.updated_at,
                NotificationPreference.user_id,
                NotificationPreference.module_key,
            ).limit(min(limit, MAX_WORKER_BATCH))
        ).all())
        session.commit()
        for user_id, module_key in keys:
            session.expire_all()
            row = session.get(NotificationPreference, (user_id, module_key))
            if row is None:
                continue
            old_json, old_updated_at = row.settings_json, row.updated_at
            record = parse_record(old_json)
            identity = registration_valid(session, row, record, current, origin) if record else None
            if identity is None:
                success = compare_and_delete(session, user_id, module_key, old_json)
                session.commit()
                count_cas(counts, success, "removed")
                continue
            user, auth = identity
            try:
                fingerprint = validated_projection(
                    snapshot_loader(session, user, auth, current),
                    user=user, auth=auth, binding=record["binding"],
                    modules=tuple(record["modules"]),
                )
            except DirectWakeRejected:
                success = compare_and_delete(session, user_id, module_key, old_json)
                session.commit()
                count_cas(counts, success, "removed")
                continue
            except Exception:
                session.rollback()
                counts["unavailable"] = counts.get("unavailable", 0) + 1
                continue

            if fingerprint == record["fingerprint"]:
                final = dict(record)
                final.update(candidate=None, state="idle", attempts=0, retry_after_ms=0, claim_ms=0)
                success = compare_and_swap(
                    session, user_id, module_key, old_json, encode_record(final), current
                )
                session.commit()
                count_cas(counts, success, "unchanged")
                continue
            if record["candidate"] != fingerprint:
                record.update(candidate=fingerprint, state="retry", attempts=0,
                              retry_after_ms=0, claim_ms=0)
            if record["state"] == "processing" and record["claim_ms"] > (
                current_ms - int(CLAIM_LEASE.total_seconds() * 1000)
            ):
                session.rollback()
                counts["leased"] = counts.get("leased", 0) + 1
                continue
            if record["attempts"] >= MAX_SEND_ATTEMPTS:
                final = dict(record)
                final["state"] = "dead"
                success = compare_and_swap(
                    session, user_id, module_key, old_json, encode_record(final), current
                )
                session.commit()
                count_cas(counts, success, "dead")
                continue
            if record["retry_after_ms"] > current_ms:
                session.rollback()
                counts["throttled"] = counts.get("throttled", 0) + 1
                continue

            record["attempts"] += 1
            record["state"], record["claim_ms"] = "processing", current_ms
            claimed_json = encode_record(record)
            claimed = compare_and_swap(
                session, user_id, module_key, old_json, claimed_json, current
            )
            session.commit()
            if not claimed:
                counts["stale"] = counts.get("stale", 0) + 1
                continue

            session.expire_all()
            claimed_row = session.get(NotificationPreference, (user_id, module_key))
            claimed_record = parse_record(claimed_row.settings_json) if claimed_row else None
            preflight_now = now if now is not None else datetime.now(UTC)
            identity = (
                registration_valid(session, claimed_row, claimed_record, preflight_now, origin)
                if claimed_row is not None
                and claimed_record is not None
                and claimed_row.settings_json == claimed_json
                else None
            )
            session.commit()
            if identity is None:
                success = compare_and_delete(session, user_id, module_key, claimed_json)
                session.commit()
                count_cas(counts, success, "removed")
                continue

            try:
                status_code = sender(
                    endpoint=record["endpoint"], p256dh=record["p256dh"],
                    auth=record["auth"], plaintext=WAKE_PLAINTEXT,
                )
                if not 200 <= status_code < 300:
                    raise DirectWakeDeliveryError(status_code)
                outcome = "sent"
            except asyncio.CancelledError:
                compare_and_swap(
                    session, user_id, module_key, claimed_json, old_json, old_updated_at
                )
                session.commit()
                raise
            except DirectWakeDeliveryError as exc:
                outcome = "invalid" if exc.status_code in {404, 410} else "retry"
            except Exception:
                outcome = "retry"

            if outcome == "invalid":
                success = compare_and_delete(session, user_id, module_key, claimed_json)
            else:
                final = dict(record)
                if outcome == "sent":
                    final.update(fingerprint=fingerprint, candidate=None, state="idle",
                                 attempts=0, retry_after_ms=0, claim_ms=0)
                else:
                    final.update(
                        state="dead" if record["attempts"] >= MAX_SEND_ATTEMPTS else "retry",
                        retry_after_ms=current_ms + min(
                            30 * 60_000, (2 ** record["attempts"]) * 60_000
                        ), claim_ms=0,
                    )
                success = compare_and_swap(
                    session, user_id, module_key, claimed_json, encode_record(final), current
                )
            session.commit()
            count_cas(counts, success, outcome)
    return counts
