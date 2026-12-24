from __future__ import annotations

import base64
from datetime import UTC, datetime
import json

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.main import app
from app.models import NotificationPreference
from app.security.csrf import CSRF_HEADER_NAME
from app.services.modules import ModuleService
from test_notification_hardening import _configure, _seed

ORIGIN = "https://ntfy.family.multihost.ing"
ENDPOINT = f"{ORIGIN}/upAb3dE5gH7jK9?up=1"


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


@pytest.mark.anyio
async def test_real_snapshot_drives_main_app_direct_wake_lifecycle_and_session_binding(
    tmp_path, monkeypatch
) -> None:
    _configure(tmp_path, monkeypatch)
    monkeypatch.setenv("DIRECT_WAKE_ORIGIN", ORIGIN)
    get_settings.cache_clear()
    seed = _seed()
    with seed["factory"]() as session:
        ModuleService().ensure_catalog(session)
        session.add(
            NotificationPreference(
                user_id=seed["parent_id"],
                module_key="chores",
                settings_json=json.dumps({"native_push_enabled": True}),
                updated_at=datetime.now(UTC),
            )
        )
        session.commit()

    public_key = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    payload = {
        "endpoint": ENDPOINT,
        "p256dh": _b64(public_key),
        "auth": _b64(b"0123456789abcdef"),
        "modules": ["chores"],
    }
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        login = await client.post(
            "/chore-api/auth/login",
            json={"email": seed["parent_email"], "password": "password123"},
        )
        assert login.status_code == 200
        csrf = login.json()["csrf_token"]
        snapshot = await client.get("/chore-api/push/direct/snapshot")
        assert snapshot.status_code == 200
        assert snapshot.json()["enabled"] == ["chores"]
        payload["binding"] = snapshot.json()["binding"]

        registered = await client.put(
            "/chore-api/push/direct/wake",
            headers={CSRF_HEADER_NAME: csrf},
            json=payload,
        )
        assert registered.status_code == 200
        assert registered.json() == {"origin": ORIGIN, "registered": True}
        assert (await client.get("/chore-api/push/direct/wake")).json()["registered"] is True
        removed = await client.delete(
            "/chore-api/push/direct/wake", headers={CSRF_HEADER_NAME: csrf}
        )
        assert removed.status_code == 204
        assert (await client.get("/chore-api/push/direct/wake")).json()["registered"] is False

    async with AsyncClient(transport=transport, base_url="http://testserver") as foreign:
        login = await foreign.post(
            "/chore-api/auth/login",
            json={"email": seed["parent_email"], "password": "password123"},
        )
        assert login.status_code == 200
        rejected = await foreign.put(
            "/chore-api/push/direct/wake",
            headers={CSRF_HEADER_NAME: login.json()["csrf_token"]},
            json=payload,
        )
        assert rejected.status_code == 400
        assert rejected.json() == {"detail": "Invalid direct wake registration."}
