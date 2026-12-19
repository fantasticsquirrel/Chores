from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from household_fixtures import household_with_owner

from app.api.notifications import get_my_notification, list_my_notifications
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import (
    AuthSession,
    NativePushSubscription,
    Notification,
    NotificationDeliveryAttempt,
    PushSubscription,
    User,
)
from app.services.modules import ModuleService
from app.services.native_push_delivery import process_pending_native_push_deliveries
from app.services.notification_preferences import update_user_notification_settings
from app.services.notification_push import process_pending_push_deliveries


NOW = datetime(2032, 6, 1, 12, tzinfo=UTC)


@pytest.fixture
def delivery_db(tmp_path: Path, monkeypatch):
    database_url = f"sqlite:///{tmp_path / 'conflict-routing.db'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    monkeypatch.setenv("PUSH_VAPID_PRIVATE_KEY", "offline-private-key")
    monkeypatch.setenv("NATIVE_PUSH_ENABLED", "true")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(database_url)
    with factory() as session:
        household = household_with_owner(session, name="Routing", timezone="UTC")
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        ModuleService().ensure_catalog(session)
        update_user_notification_settings(
            session,
            owner.id,
            "chores",
            {
                "push_enabled": True,
                "quiet_hours_start": "",
                "quiet_hours_end": "",
            },
        )
        auth = AuthSession(
            user_id=owner.id,
            token_hash="f" * 64,
            expires_at=NOW + timedelta(days=2),
        )
        session.add(auth)
        session.flush()
        browser = PushSubscription(
            user_id=owner.id,
            endpoint="https://fcm.googleapis.com/fcm/send/offline",
            p256dh="p",
            auth="a",
            device_label="browser",
            enabled=True,
            last_seen_at=NOW,
        )
        native = NativePushSubscription(
            user_id=owner.id,
            household_id=household.id,
            session_id=auth.id,
            token="ExpoPushToken[conflict_routing_fixture]",
            platform="android",
            enabled=True,
            last_seen_at=NOW,
        )
        session.add_all((browser, native))
        session.commit()
        seed = {
            "factory": factory,
            "household_id": household.id,
            "owner_id": owner.id,
            "browser_id": browser.id,
            "native_id": native.id,
            "auth_id": auth.id,
        }
    try:
        yield seed
    finally:
        get_settings.cache_clear()


def _notifications(session, seed: dict[str, object]) -> tuple[Notification, Notification]:
    conflict = Notification(
        household_id=seed["household_id"],
        user_id=seed["owner_id"],
        module_key="chores",
        category="calendar_conflict",
        title="Mislabeled conflict",
        body="Must fail closed",
        link_url="/chore/chores",
        in_app_visible=True,
    )
    ordinary = Notification(
        household_id=seed["household_id"],
        user_id=seed["owner_id"],
        module_key="chores",
        category="general",
        title="Ordinary chore notice",
        body="Must keep routing normally",
        link_url="/chore/chores",
        in_app_visible=True,
    )
    session.add_all((conflict, ordinary))
    session.flush()
    return conflict, ordinary


def test_mislabeled_calendar_conflict_is_hidden_from_inbox_count_and_open(
    delivery_db,
) -> None:
    with delivery_db["factory"]() as session:
        owner = session.get(User, delivery_db["owner_id"])
        assert owner is not None
        conflict, ordinary = _notifications(session, delivery_db)
        session.commit()

        inbox = list_my_notifications(
            unread=0,
            limit=50,
            session=session,
            user=owner,
        )

        assert inbox.unread_count == 1
        assert [item.id for item in inbox.items] == [ordinary.id]
        with pytest.raises(HTTPException) as exc:
            get_my_notification(
                notification_id=conflict.id,
                session=session,
                user=owner,
            )
        assert exc.value.status_code == 404
        assert get_my_notification(
            notification_id=ordinary.id,
            session=session,
            user=owner,
        ).id == ordinary.id


def test_mislabeled_calendar_conflict_is_blocked_by_browser_push_worker(
    delivery_db, monkeypatch
) -> None:
    with delivery_db["factory"]() as session:
        conflict, ordinary = _notifications(session, delivery_db)
        for notification in (conflict, ordinary):
            session.add(
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel=f"push:{delivery_db['browser_id']}",
                    status="pending",
                    attempted_at=NOW,
                    error_message="attempts=0",
                )
            )
        conflict_id = conflict.id
        ordinary_id = ordinary.id
        session.commit()

    monkeypatch.setattr(
        "app.security.outbound_urls.socket.getaddrinfo",
        lambda *_args, **_kwargs: [(2, 1, 6, "", ("93.184.216.34", 443))],
    )
    calls: list[dict] = []

    counts = process_pending_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: calls.append(kwargs)
        or SimpleNamespace(status_code=201),
    )

    assert counts == {"disabled": 1, "sent": 1}
    assert len(calls) == 1
    assert json.loads(calls[0]["data"])["data"]["notification_id"] == ordinary_id
    with delivery_db["factory"]() as session:
        attempts = {
            row.notification_id: row.status
            for row in session.scalars(select(NotificationDeliveryAttempt)).all()
        }
        assert attempts == {conflict_id: "disabled", ordinary_id: "sent"}


def test_mislabeled_calendar_conflict_is_blocked_by_native_push_worker(
    delivery_db,
) -> None:
    with delivery_db["factory"]() as session:
        conflict, ordinary = _notifications(session, delivery_db)
        for notification in (conflict, ordinary):
            session.add(
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel=f"native:{delivery_db['native_id']}",
                    status="pending",
                    attempted_at=NOW,
                    error_message=json.dumps(
                        {
                            "session_id": delivery_db["auth_id"],
                            "sends": 0,
                            "receipts": 0,
                        }
                    ),
                )
            )
        conflict_id = conflict.id
        ordinary_id = ordinary.id
        session.commit()

    calls: list[dict] = []

    counts = process_pending_native_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: calls.append(kwargs)
        or {"data": {"status": "ok", "id": "ordinary-chore-ticket"}},
    )

    assert counts == {"accepted": 1}
    assert len(calls) == 1
    assert calls[0]["json"]["data"]["notification_id"] == ordinary_id
    with delivery_db["factory"]() as session:
        attempts = {
            row.notification_id: row.status
            for row in session.scalars(select(NotificationDeliveryAttempt)).all()
        }
        assert attempts == {conflict_id: "disabled", ordinary_id: "accepted"}
