from __future__ import annotations

import json
import base64
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.config import get_settings
from app.models import AuthSession, NotificationPreference
from app.schemas.direct_alerts import DirectAlertSnapshot
from app.services.direct_wake import process_direct_wake_deliveries, register_direct_wake
from test_direct_wake_api import ENDPOINT, ORIGIN, make_webpush_keys
from test_notification_hardening import _configure, _seed


def _snapshot(seed, alerts):
    return {
        "version": 1,
        "user_id": seed["parent_id"],
        "household_id": seed["household_id"],
        "binding": "d" * 64,
        "now_ms": 1_800_000_000_000,
        "valid_until_ms": 1_800_003_600_000,
        "enabled": ["calendar", "chores"],
        "alerts": alerts,
    }


def test_sender_encrypts_exact_wake_and_disables_redirects_and_environment(
    tmp_path, monkeypatch
):
    from app.services.direct_wake import send_encrypted_wake

    _configure(tmp_path, monkeypatch)
    monkeypatch.setenv("DIRECT_WAKE_ORIGIN", ORIGIN)
    get_settings.cache_clear()
    import http_ece
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    receiver_private = ec.generate_private_key(ec.SECP256R1())
    receiver_public = receiver_private.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    auth_secret = b"0123456789abcdef"
    p256dh = base64.urlsafe_b64encode(receiver_public).rstrip(b"=").decode("ascii")
    auth_key = base64.urlsafe_b64encode(auth_secret).rstrip(b"=").decode("ascii")
    captured = {}

    class Response:
        status_code = 201

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def iter_content(self, *, chunk_size):
            captured["chunk_size"] = chunk_size
            return iter((b"ok",))

    class Session:
        def __init__(self):
            self.trust_env = True
            self.proxies = {"https": "unexpected"}
            captured["session"] = self

        def post(self, url, **kwargs):
            captured["url"] = url
            captured.update(kwargs)
            return Response()

    monkeypatch.setattr("requests.Session", Session)
    assert (
        send_encrypted_wake(
            endpoint=ENDPOINT,
            p256dh=p256dh,
            auth=auth_key,
            plaintext=b"fm-sync-v1",
        )
        == 201
    )
    assert captured["session"].trust_env is False
    assert captured["session"].proxies == {}
    assert captured["allow_redirects"] is False
    assert captured["stream"] is True
    assert captured["timeout"] == (3, 5)
    assert captured["headers"]["Content-Encoding"] == "aes128gcm"
    assert captured["headers"]["X-UnifiedPush"] == "1"
    assert b"fm-sync-v1" not in captured["data"]
    assert http_ece.decrypt(
        captured["data"],
        private_key=receiver_private,
        auth_secret=auth_secret,
        version="aes128gcm",
    ) == b"fm-sync-v1"


def test_worker_wakes_only_after_stable_snapshot_change_and_cancellation(
    tmp_path, monkeypatch
):
    _configure(tmp_path, monkeypatch)
    monkeypatch.setenv("DIRECT_WAKE_ORIGIN", ORIGIN)
    get_settings.cache_clear()
    seed = _seed()
    initial_alert = {
        "key": "a" * 64,
        "module": "calendar",
        "due_ms": 1_800_000_060_000,
        "expires_ms": 1_800_003_600_000,
    }
    state = {"alerts": [initial_alert]}

    def load(_db, _user, _auth, _now):
        return DirectAlertSnapshot.model_validate(_snapshot(seed, state["alerts"]))

    p256dh, auth_key = make_webpush_keys()
    with seed["factory"]() as db:
        user = db.get(__import__("app.models", fromlist=["User"]).User, seed["parent_id"])
        auth = AuthSession(
            user_id=user.id,
            session_generation=user.session_generation,
            token_hash="e" * 64,
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            ip_address="",
            user_agent="test",
        )
        db.add(auth)
        db.flush()
        register_direct_wake(
            db,
            user=user,
            auth=auth,
            endpoint=ENDPOINT,
            p256dh=p256dh,
            auth_key=auth_key,
            binding="d" * 64,
            modules=("calendar",),
            origin=ORIGIN,
            snapshot_loader=load,
        )
        db.commit()

    sent = []
    sender = lambda **kwargs: sent.append(kwargs) or 201
    assert process_direct_wake_deliveries(snapshot_loader=load, sender=sender) == {
        "unchanged": 1
    }
    assert sent == []

    state["alerts"] = []
    result = process_direct_wake_deliveries(snapshot_loader=load, sender=sender)
    assert result == {"sent": 1}
    assert len(sent) == 1
    assert sent[0]["endpoint"] == ENDPOINT
    assert sent[0]["plaintext"] == b"fm-sync-v1"

    assert process_direct_wake_deliveries(snapshot_loader=load, sender=sender) == {
        "unchanged": 1
    }
    assert len(sent) == 1

    replacement_endpoint = ORIGIN + "/upZ9y8X7w6V5u4?up=1"
    state["alerts"] = [initial_alert]

    def replace_while_sending(**_kwargs):
        with seed["factory"]() as replacing:
            row = replacing.scalar(
                select(NotificationPreference).where(
                    NotificationPreference.module_key.like("direct_wake:%")
                )
            )
            record = json.loads(row.settings_json)
            record["endpoint"] = replacement_endpoint
            row.settings_json = json.dumps(record, separators=(",", ":"), sort_keys=True)
            replacing.commit()
        return 201

    assert process_direct_wake_deliveries(
        snapshot_loader=load, sender=replace_while_sending
    ) == {"stale": 1}
    with seed["factory"]() as db:
        row = db.scalar(
            select(NotificationPreference).where(
                NotificationPreference.module_key.like("direct_wake:%")
            )
        )
        assert json.loads(row.settings_json)["endpoint"] == replacement_endpoint


def test_worker_removes_revoked_session_without_network(tmp_path, monkeypatch):
    _configure(tmp_path, monkeypatch)
    monkeypatch.setenv("DIRECT_WAKE_ORIGIN", ORIGIN)
    get_settings.cache_clear()
    seed = _seed()
    p256dh, auth_key = make_webpush_keys()

    def load(_db, _user, _auth, _now):
        return _snapshot(seed, [])

    with seed["factory"]() as db:
        from app.models import User

        user = db.get(User, seed["parent_id"])
        auth = AuthSession(
            user_id=user.id,
            session_generation=user.session_generation,
            token_hash="f" * 64,
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            ip_address="",
            user_agent="test",
        )
        db.add(auth)
        db.flush()
        register_direct_wake(
            db,
            user=user,
            auth=auth,
            endpoint=ENDPOINT,
            p256dh=p256dh,
            auth_key=auth_key,
            binding="d" * 64,
            modules=("calendar",),
            origin=ORIGIN,
            snapshot_loader=load,
        )
        auth.revoked_at = datetime.now(UTC)
        db.commit()

    sent = []
    assert process_direct_wake_deliveries(snapshot_loader=load, sender=lambda **kw: sent.append(kw)) == {
        "removed": 1
    }
    assert sent == []
    with seed["factory"]() as db:
        assert db.scalar(
            select(NotificationPreference).where(
                NotificationPreference.module_key.like("direct_wake:%")
            )
        ) is None
