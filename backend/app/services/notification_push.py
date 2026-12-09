"""Push notification queueing, durable delivery leases, and retry mechanics."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import json
import logging
from pathlib import Path
import secrets
import time
from typing import Any, Callable

from sqlalchemy import and_, case, func, or_, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.models import Household, Notification, NotificationDeliveryAttempt, PushSubscription, User
from app.security.outbound_urls import UnsafeOutboundUrl, validate_push_endpoint
from app.services.notification_preferences import get_user_notification_settings, quiet_hours_end

PUSH_TIMEOUT_SECONDS = 5
MAX_PUSH_ATTEMPTS = 3
PUSH_LEASE = timedelta(minutes=5)
MAX_CLAIMS_PER_RUN = 100
WORKER_RUN_BUDGET_SECONDS = 30.0
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class _Claim:
    attempt_id: int
    token: str
    reclaimed: bool


@dataclass(frozen=True)
class _SubscriptionBinding:
    subscription_id: int
    user_id: int
    endpoint: str
    p256dh: str
    auth: str


@dataclass(frozen=True)
class _PreparedDelivery:
    attempt_count: int
    binding: _SubscriptionBinding
    payload: str


@dataclass(frozen=True)
class _Outcome:
    status: str
    attempted_at: datetime
    error_message: str
    disable_binding: _SubscriptionBinding | None = None


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _db_datetime(value: datetime) -> datetime:
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value


def _clock(now: datetime | None) -> datetime:
    return _db_datetime(now if now is not None else _utc_now())


def enqueue_push_delivery_attempts(session: Session, notification: Notification) -> None:
    """Queue one delivery attempt per active subscription without network I/O."""
    subscriptions = session.scalars(select(PushSubscription).where(
        PushSubscription.user_id == notification.user_id,
        PushSubscription.enabled.is_(True),
    )).all()
    for subscription in subscriptions:
        channel = f"push:{subscription.id}"
        if session.scalar(select(NotificationDeliveryAttempt.id).where(
            NotificationDeliveryAttempt.notification_id == notification.id,
            NotificationDeliveryAttempt.channel == channel,
        )) is None:
            session.add(NotificationDeliveryAttempt(
                notification_id=notification.id, channel=channel, status="pending",
                attempted_at=_db_datetime(_utc_now()), error_message="attempts=0",
            ))


def _private_key() -> str:
    from app.config import get_settings
    value = get_settings().push_vapid_private_key
    if not value:
        return ""
    try:
        path = Path(value)
        if path.is_file():
            return path.read_text()
    except OSError:
        pass
    return value


def _default_sender(**kwargs: Any) -> Any:
    import requests
    from pywebpush import webpush
    kwargs.pop("allow_redirects", None)

    class _NoRedirectSession(requests.Session):
        def request(self, *args: Any, **request_kwargs: Any) -> Any:
            request_kwargs["allow_redirects"] = False
            return super().request(*args, **request_kwargs)

    with _NoRedirectSession() as session:
        kwargs["requests_session"] = session
        return webpush(**kwargs)


def _attempt_count(error_message: str) -> int:
    prefix = (error_message or "").split(";", 1)[0]
    try:
        return int(prefix.removeprefix("attempts="))
    except ValueError:
        return 0


def _eligible(clock: datetime):
    return or_(
        NotificationDeliveryAttempt.status == "pending",
        and_(NotificationDeliveryAttempt.status == "retry", NotificationDeliveryAttempt.attempted_at <= clock),
        and_(NotificationDeliveryAttempt.status == "processing", NotificationDeliveryAttempt.attempted_at <= clock - PUSH_LEASE),
    )


def _queue_metrics(factory: sessionmaker, clock: datetime) -> dict[str, int | float]:
    active = ("pending", "retry", "processing")
    with factory() as session:
        row = session.execute(select(
            func.count(case((NotificationDeliveryAttempt.status.in_(active), 1))),
            func.count(case((_eligible(clock), 1))),
            func.count(case((NotificationDeliveryAttempt.status == "processing", 1))),
            func.count(case((NotificationDeliveryAttempt.status == "retry", 1))),
            func.count(case((NotificationDeliveryAttempt.status == "dead", 1))),
            func.min(case((NotificationDeliveryAttempt.status.in_(("pending", "retry")), NotificationDeliveryAttempt.attempted_at))),
        ).where(
            NotificationDeliveryAttempt.channel.like("push:%"),
            NotificationDeliveryAttempt.status.in_((*active, "dead")),
        )).one()
    oldest = row[5]
    return {
        "active_depth": int(row[0]), "ready_depth": int(row[1]),
        "processing_depth": int(row[2]), "retry_jobs": int(row[3]),
        "dead_jobs": int(row[4]),
        "oldest_queued_age_seconds": max(0.0, (clock - oldest).total_seconds()) if oldest else 0.0,
    }


def _claim_one(factory: sessionmaker, *, now: datetime | None) -> _Claim | None:
    # Selection is a snapshot; the conditional UPDATE is the atomic claim.
    for _ in range(3):
        claim_clock = _clock(now)
        with factory() as session:
            candidate = session.execute(select(
                NotificationDeliveryAttempt.id, NotificationDeliveryAttempt.status,
                NotificationDeliveryAttempt.attempted_at, NotificationDeliveryAttempt.lease_token,
            ).where(
                NotificationDeliveryAttempt.channel.like("push:%"), _eligible(claim_clock),
            ).order_by(NotificationDeliveryAttempt.id).limit(1)).one_or_none()
            if candidate is None:
                return None
            token = secrets.token_urlsafe(24)
            result = session.execute(update(NotificationDeliveryAttempt).where(
                NotificationDeliveryAttempt.id == candidate.id,
                NotificationDeliveryAttempt.channel.like("push:%"),
                NotificationDeliveryAttempt.status == candidate.status,
                NotificationDeliveryAttempt.attempted_at == candidate.attempted_at,
                NotificationDeliveryAttempt.lease_token == candidate.lease_token,
                _eligible(claim_clock),
            ).values(status="processing", attempted_at=claim_clock, lease_token=token),
                execution_options={"synchronize_session": False})
            session.commit()
            if result.rowcount == 1:
                return _Claim(candidate.id, token, candidate.status == "processing")
    return None


def _prepare(factory: sessionmaker, claim: _Claim, *, now: datetime | None) -> _PreparedDelivery | _Outcome:
    result_clock = _clock(now)
    with factory() as session:
        attempt = session.get(NotificationDeliveryAttempt, claim.attempt_id)
        if attempt is None or attempt.status != "processing" or attempt.lease_token != claim.token:
            return _Outcome("stale", result_clock, "")
        attempts = _attempt_count(attempt.error_message)
        try:
            subscription_id = int(attempt.channel.split(":", 1)[1])
        except (IndexError, ValueError):
            return _Outcome("dead", result_clock, "attempts=0;invalid queue channel")
        notification = session.get(Notification, attempt.notification_id)
        subscription = session.get(PushSubscription, subscription_id)
        if notification is None or subscription is None or not subscription.enabled:
            return _Outcome("disabled", result_clock, attempt.error_message)
        binding = _SubscriptionBinding(subscription.id, subscription.user_id, subscription.endpoint, subscription.p256dh, subscription.auth)
        if subscription.user_id != notification.user_id:
            return _Outcome("dead", result_clock, "attempts=0;subscription ownership mismatch")
        user = session.get(User, notification.user_id)
        household = session.get(Household, notification.household_id)
        if user is None or household is None or user.household_id != notification.household_id:
            return _Outcome("dead", result_clock, attempt.error_message)
        preferences = get_user_notification_settings(session, user.id).get(notification.module_key, {})
        quiet_until = quiet_hours_end(result_clock.replace(tzinfo=UTC), household.timezone, preferences)
        if quiet_until is not None:
            return _Outcome("retry", _db_datetime(quiet_until), f"attempts={attempts};quiet-hours")
        payload = json.dumps({"title": notification.title, "body": notification.body, "link_url": notification.link_url})[:4096]
        return _PreparedDelivery(attempts, binding, payload)


def _lease_is_current(factory: sessionmaker, claim: _Claim) -> bool:
    with factory() as session:
        return session.scalar(select(NotificationDeliveryAttempt.id).where(
            NotificationDeliveryAttempt.id == claim.attempt_id,
            NotificationDeliveryAttempt.status == "processing",
            NotificationDeliveryAttempt.channel.like("push:%"),
            NotificationDeliveryAttempt.lease_token == claim.token,
        )) is not None


def _finalize(factory: sessionmaker, claim: _Claim, outcome: _Outcome) -> bool:
    with factory() as session:
        result = session.execute(update(NotificationDeliveryAttempt).where(
            NotificationDeliveryAttempt.id == claim.attempt_id,
            NotificationDeliveryAttempt.status == "processing",
            NotificationDeliveryAttempt.channel.like("push:%"),
            NotificationDeliveryAttempt.lease_token == claim.token,
        ).values(status=outcome.status, attempted_at=outcome.attempted_at,
                 error_message=outcome.error_message, lease_token=None),
            execution_options={"synchronize_session": False})
        if result.rowcount != 1:
            session.rollback()
            return False
        binding = outcome.disable_binding
        if binding is not None:
            session.execute(update(PushSubscription).where(
                PushSubscription.id == binding.subscription_id,
                PushSubscription.user_id == binding.user_id,
                PushSubscription.endpoint == binding.endpoint,
                PushSubscription.p256dh == binding.p256dh,
                PushSubscription.auth == binding.auth,
                PushSubscription.enabled.is_(True),
            ).values(enabled=False, disabled_at=outcome.attempted_at),
                execution_options={"synchronize_session": False})
        session.commit()
        return True


def _record_duration(metrics: dict[str, int | float], name: str, duration: float) -> None:
    milliseconds = round(duration * 1000, 3)
    metrics[name] = round(float(metrics.get(name, 0.0)) + milliseconds, 3)
    metrics[f"{name}_max"] = max(float(metrics.get(f"{name}_max", 0.0)), milliseconds)


def _emit_metrics(metrics: dict[str, int | float], sink: Callable[[dict[str, int | float]], None] | None) -> None:
    if sink:
        sink(dict(metrics))
    else:
        logger.info("browser_push.queue_run metrics=%s", json.dumps(metrics, sort_keys=True))


def process_pending_push_deliveries(
    *, limit: int = 100, now: datetime | None = None,
    sender: Callable[..., Any] = _default_sender,
    metrics_sink: Callable[[dict[str, int | float]], None] | None = None,
    monotonic: Callable[[], float] = time.perf_counter,
) -> dict[str, int]:
    """Process browser push at-least-once, one committed lease at a time."""
    from app.config import get_settings
    from app.db import get_session_factory
    settings = get_settings()
    factory = get_session_factory(settings.database_url)
    started = monotonic()
    metrics = _queue_metrics(factory, _clock(now)) | {
        "claims": 0, "lease_reclaims": 0, "possible_duplicate_deliveries": 0,
        "sends": 0, "stale_results": 0, "claim_duration_ms": 0.0,
        "claim_duration_ms_max": 0.0, "send_duration_ms": 0.0,
        "send_duration_ms_max": 0.0, "finalization_duration_ms": 0.0,
        "finalization_duration_ms_max": 0.0, "run_budget_exhausted": 0,
    }
    counts: dict[str, int] = {}
    try:
        for _ in range(min(max(limit, 0), MAX_CLAIMS_PER_RUN)):
            claim_started = monotonic()
            if claim_started - started >= WORKER_RUN_BUDGET_SECONDS:
                metrics["run_budget_exhausted"] = 1
                break
            claim = _claim_one(factory, now=now)
            _record_duration(metrics, "claim_duration_ms", monotonic() - claim_started)
            if claim is None:
                break
            metrics["claims"] += 1
            if claim.reclaimed:
                metrics["lease_reclaims"] += 1
                # Provider receipts are unavailable; this is bounded risk, not
                # a claim that a duplicate was actually observed.
                metrics["possible_duplicate_deliveries"] += 1
            prepared = _prepare(factory, claim, now=now)
            if isinstance(prepared, _Outcome):
                if prepared.status == "stale":
                    metrics["stale_results"] += 1
                    continue
                outcome = prepared
            else:
                send_started = monotonic()
                try:
                    # DNS, key reads, and provider I/O occur with no DB session open.
                    validate_push_endpoint(prepared.binding.endpoint)
                    private_key = _private_key()
                    if not _lease_is_current(factory, claim):
                        metrics["stale_results"] += 1
                        continue
                    metrics["sends"] += 1
                    response = sender(
                        subscription_info={"endpoint": prepared.binding.endpoint,
                                           "keys": {"p256dh": prepared.binding.p256dh, "auth": prepared.binding.auth}},
                        data=prepared.payload, vapid_private_key=private_key,
                        vapid_claims={"sub": settings.push_vapid_claims_sub},
                        timeout=PUSH_TIMEOUT_SECONDS, allow_redirects=False,
                    )
                    status_code = getattr(response, "status_code", 201)
                    if status_code in {404, 410}:
                        raise _GoneSubscription(status_code)
                    if not 200 <= status_code < 300:
                        raise RuntimeError(f"push service returned {status_code}")
                    outcome = _Outcome("sent", _clock(now), "")
                except Exception as exc:
                    result_clock = _clock(now)
                    status_code = getattr(getattr(exc, "response", None), "status_code", None)
                    if isinstance(exc, (UnsafeOutboundUrl, _GoneSubscription)) or status_code in {404, 410}:
                        outcome = _Outcome("disabled", result_clock,
                            f"attempts={prepared.attempt_count + 1};{str(exc)[:900]}", prepared.binding)
                    else:
                        failures = prepared.attempt_count + 1
                        outcome = _Outcome("dead" if failures >= MAX_PUSH_ATTEMPTS else "retry",
                            result_clock + timedelta(minutes=(2 if failures == 1 else 8)),
                            f"attempts={failures};{str(exc)[:900]}")
                finally:
                    _record_duration(metrics, "send_duration_ms", monotonic() - send_started)
            finalize_started = monotonic()
            finalized = _finalize(factory, claim, outcome)
            _record_duration(metrics, "finalization_duration_ms", monotonic() - finalize_started)
            if finalized:
                counts[outcome.status] = counts.get(outcome.status, 0) + 1
                key = f"outcome_{outcome.status}"
                metrics[key] = int(metrics.get(key, 0)) + 1
            else:
                metrics["stale_results"] += 1
    finally:
        metrics["run_duration_ms"] = round((monotonic() - started) * 1000, 3)
        _emit_metrics(metrics, metrics_sink)
    return counts


class _GoneSubscription(RuntimeError):
    def __init__(self, status_code: int) -> None:
        super().__init__(f"push subscription returned {status_code}")
        self.response = type("Response", (), {"status_code": status_code})()


__all__ = ["MAX_PUSH_ATTEMPTS", "PUSH_TIMEOUT_SECONDS", "enqueue_push_delivery_attempts", "process_pending_push_deliveries"]
