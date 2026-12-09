"""Browser push lease behavior against isolated, real SQLite databases."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
import itertools
from threading import Event, Thread
from types import SimpleNamespace

import pytest
from sqlalchemy import select, update

from app.models import Notification, NotificationDeliveryAttempt, PushSubscription
from app.services.notification_creation import create_notification
from app.services.notification_preferences import update_user_notification_settings
from app.services.push_subscriptions import upsert_push_subscription
from test_notification_hardening import _configure, _public_dns, _seed


NOW = datetime(2031, 2, 3, 12, tzinfo=UTC)


@pytest.fixture
def queue(tmp_path, monkeypatch):
    _configure(tmp_path, monkeypatch)
    seed = _seed()
    monkeypatch.setattr("socket.getaddrinfo", _public_dns)
    with seed["factory"]() as session:
        update_user_notification_settings(
            session,
            seed["parent_id"],
            "chores",
            {"push_enabled": True, "quiet_hours_start": "", "quiet_hours_end": ""},
        )
        subscription = upsert_push_subscription(
            session,
            user_id=seed["parent_id"],
            endpoint="https://fcm.googleapis.com/durable-lease",
            p256dh="public-key",
            auth="auth-key",
            device_label="lease fixture",
        )
        session.commit()
        seed["subscription_id"] = subscription.id
    return seed


def enqueue(queue, dedup_key: str) -> int:
    with queue["factory"]() as session:
        notification = create_notification(
            session,
            household_id=queue["household_id"],
            user_id=queue["parent_id"],
            category="general",
            title=f"Title {dedup_key}",
            body=f"Body {dedup_key}",
            dedup_key=dedup_key,
        )
        session.commit()
        assert notification is not None
        return notification.id


def process(**kwargs):
    from app.services.notification_push import process_pending_push_deliveries

    return process_pending_push_deliveries(**kwargs)


def test_sender_runs_without_database_transaction_and_each_result_is_durable_before_next_claim(queue):
    first = enqueue(queue, "isolation-one")
    second = enqueue(queue, "isolation-two")
    observed: list[int] = []

    def sender(**kwargs):
        payload = kwargs["data"]
        with queue["factory"]() as independent:
            processing = independent.scalars(
                select(NotificationDeliveryAttempt)
                .where(NotificationDeliveryAttempt.status == "processing")
                .order_by(NotificationDeliveryAttempt.id)
            ).all()
            assert len(processing) == 1
            assert processing[0].lease_token
            already_sent = independent.scalar(
                select(NotificationDeliveryAttempt.id).where(NotificationDeliveryAttempt.status == "sent")
            )
            if observed:
                assert already_sent is not None, "the prior result must commit before the next provider call"
            independent.execute(
                update(Notification)
                .where(Notification.id == processing[0].notification_id)
                .values(body="changed concurrently")
            )
            independent.commit()  # A genuine independent writer must not be blocked by worker I/O.
            observed.append(processing[0].notification_id)
        assert "changed concurrently" not in payload
        return SimpleNamespace(status_code=201)

    assert process(limit=2, now=NOW, sender=sender) == {"sent": 2}
    assert observed == [first, second]


def test_slow_stale_owner_cannot_finalize_or_disable_after_reclaim(queue):
    enqueue(queue, "slow-reclaim")
    entered = Event()
    release = Event()
    old_result: list[dict[str, int]] = []

    class Gone(Exception):
        response = SimpleNamespace(status_code=410)

    def slow_gone(**_kwargs):
        entered.set()
        assert release.wait(5)
        raise Gone("gone")

    thread = Thread(
        target=lambda: old_result.append(process(limit=1, now=NOW, sender=slow_gone)),
        daemon=True,
    )
    thread.start()
    assert entered.wait(5)

    metrics: dict[str, int | float] = {}
    assert process(
        limit=1,
        now=NOW + timedelta(minutes=5),
        sender=lambda **_kwargs: SimpleNamespace(status_code=201),
        metrics_sink=metrics.update,
    ) == {"sent": 1}
    release.set()
    thread.join(5)
    assert not thread.is_alive()
    assert old_result == [{}]
    assert metrics["lease_reclaims"] == 1
    assert metrics["possible_duplicate_deliveries"] == 1
    assert metrics["stale_results"] == 0

    with queue["factory"]() as session:
        attempt = session.scalar(select(NotificationDeliveryAttempt))
        subscription = session.get(PushSubscription, queue["subscription_id"])
        assert attempt.status == "sent"
        assert attempt.lease_token is None
        assert subscription.enabled is True


def test_claim_survives_worker_crash_and_old_processing_row_recovers_after_five_minutes(queue):
    enqueue(queue, "crash-recovery")

    class SimulatedCrash(BaseException):
        pass

    with pytest.raises(SimulatedCrash):
        process(limit=1, now=NOW, sender=lambda **_kwargs: (_ for _ in ()).throw(SimulatedCrash()))

    with queue["factory"]() as session:
        claimed = session.scalar(select(NotificationDeliveryAttempt))
        assert claimed.status == "processing"
        assert claimed.lease_token

    calls: list[object] = []
    sender = lambda **kwargs: calls.append(kwargs) or SimpleNamespace(status_code=201)
    assert process(limit=1, now=NOW + timedelta(minutes=4, seconds=59), sender=sender) == {}
    assert process(limit=1, now=NOW + timedelta(minutes=5), sender=sender) == {"sent": 1}
    assert len(calls) == 1


def test_metrics_are_aggregate_deterministic_bounded_and_do_not_contain_secrets(queue):
    enqueue(queue, "metrics")
    with queue["factory"]() as session:
        attempt = session.scalar(select(NotificationDeliveryAttempt))
        attempt.attempted_at = (NOW - timedelta(seconds=30)).replace(tzinfo=None)
        session.commit()

    ticks = (value / 1000 for value in itertools.count())
    metrics: dict[str, int | float] = {}
    assert process(
        limit=1,
        now=NOW,
        sender=lambda **_kwargs: SimpleNamespace(status_code=201),
        metrics_sink=metrics.update,
        monotonic=lambda: next(ticks),
    ) == {"sent": 1}

    assert metrics == {
        "active_depth": 1,
        "claim_duration_ms": 1.0,
        "claim_duration_ms_max": 1.0,
        "claims": 1,
        "dead_jobs": 0,
        "finalization_duration_ms": 1.0,
        "finalization_duration_ms_max": 1.0,
        "lease_reclaims": 0,
        "oldest_queued_age_seconds": 30.0,
        "outcome_sent": 1,
        "possible_duplicate_deliveries": 0,
        "processing_depth": 0,
        "ready_depth": 1,
        "retry_jobs": 0,
        "run_budget_exhausted": 0,
        "run_duration_ms": 7.0,
        "send_duration_ms": 1.0,
        "send_duration_ms_max": 1.0,
        "sends": 1,
        "stale_results": 0,
    }
    rendered = repr(metrics)
    assert "public-key" not in rendered
    assert "auth-key" not in rendered
    assert "fcm.googleapis.com" not in rendered


def test_browser_worker_never_claims_native_channel(queue):
    notification_id = enqueue(queue, "channel-isolation")
    with queue["factory"]() as session:
        session.add(
            NotificationDeliveryAttempt(
                notification_id=notification_id,
                channel="native:999",
                status="pending",
                attempted_at=NOW.replace(tzinfo=None),
                error_message="native fixture",
            )
        )
        session.commit()

    assert process(limit=5, now=NOW, sender=lambda **_kwargs: SimpleNamespace(status_code=201)) == {"sent": 1}
    with queue["factory"]() as session:
        native = session.scalar(
            select(NotificationDeliveryAttempt).where(NotificationDeliveryAttempt.channel == "native:999")
        )
        assert native.status == "pending"
        assert native.lease_token is None
