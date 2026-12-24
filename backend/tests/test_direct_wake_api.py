from __future__ import annotations

import base64
from datetime import UTC, datetime
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from starlette.requests import Request
from starlette.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.api.direct_wake import current_direct_auth_session, router
from app.api.dependencies import get_current_user, get_db_session
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import AuthSession, NotificationPreference
from app.security.csrf import CSRF_COOKIE_NAME, CSRF_HEADER_NAME, create_csrf_token
from app.security.sessions import SESSION_COOKIE_NAME, create_session_token, hash_session_token
from test_notification_hardening import _configure, _seed

ORIGIN = "https://ntfy.family.multihost.ing"
ENDPOINT = ORIGIN + "/upAb3dE5gH7jK9?up=1"


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def make_webpush_keys() -> tuple[str, str]:
    public = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    return _b64(public), _b64(b"0123456789abcdef")


@pytest.fixture
def webpush_keys() -> tuple[str, str]:
    return make_webpush_keys()


@pytest.fixture
def direct_api(tmp_path, monkeypatch):
    _configure(tmp_path, monkeypatch)
    monkeypatch.setenv("DIRECT_WAKE_ORIGIN", ORIGIN)
    get_settings.cache_clear()
    seed = _seed()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as db:
        token = create_session_token(db, seed["parent_id"], max_age_seconds=3600)
        db.commit()
        auth = db.scalar(select(AuthSession).where(AuthSession.token_hash == hash_session_token(token)))
        seed["auth_id"] = auth.id
        seed["binding"] = "b" * 64
        seed["user"] = db.get(__import__("app.models", fromlist=["User"]).User, seed["parent_id"])
        seed["auth"] = auth

    def snapshot(*_args, **_kwargs):
        return {
            "version": 1,
            "user_id": seed["parent_id"],
            "household_id": seed["household_id"],
            "binding": seed["binding"],
            "now_ms": 1_800_000_000_000,
            "valid_until_ms": 1_800_003_600_000,
            "enabled": ["calendar", "chores"],
            "alerts": [
                {
                    "key": "a" * 64,
                    "module": "calendar",
                    "due_ms": 1_800_000_060_000,
                    "expires_ms": 1_800_003_600_000,
                }
            ],
        }

    monkeypatch.setattr("app.services.direct_wake.snapshot_service_adapter", snapshot)
    class ScopedCsrfMiddleware:
        def __init__(self, app):
            self.app = app

        async def __call__(self, scope, receive, send):
            request = Request(scope)
            if request.method in {"PUT", "DELETE"} and (
                request.cookies.get(CSRF_COOKIE_NAME)
                != request.headers.get(CSRF_HEADER_NAME)
            ):
                await JSONResponse(
                    {"detail": "CSRF token missing or invalid."}, status_code=403
                )(scope, receive, send)
                return
            await self.app(scope, receive, send)

    app = FastAPI()
    app.add_middleware(ScopedCsrfMiddleware)
    app.include_router(router, prefix="/chore-api")

    async def scoped_session():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db_session] = scoped_session

    async def scoped_user():
        return seed["user"]

    async def scoped_auth():
        return seed["auth"]

    app.dependency_overrides[get_current_user] = scoped_user
    app.dependency_overrides[current_direct_auth_session] = scoped_auth
    csrf = create_csrf_token()
    seed["app"] = app
    seed["cookies"] = {SESSION_COOKIE_NAME: token, CSRF_COOKIE_NAME: csrf}
    seed["headers"] = {CSRF_HEADER_NAME: csrf}
    yield seed


@pytest.mark.anyio
async def test_direct_wake_crud_is_opaque_csrf_and_current_session_scoped(direct_api, webpush_keys, monkeypatch):
    p256dh, auth = webpush_keys
    async with AsyncClient(
        transport=ASGITransport(app=direct_api["app"]),
        base_url="http://testserver",
        cookies=direct_api["cookies"],
    ) as client:
        status = await client.get("/chore-api/push/direct/wake")
        assert status.headers["cache-control"] == "private, no-store"
        assert status.json() == {
            "origin": ORIGIN,
            "registered": False,
        }
        payload = {
            "endpoint": ENDPOINT,
            "p256dh": p256dh,
            "auth": auth,
            "binding": direct_api["binding"],
            "modules": ["calendar"],
        }
        assert (await client.put("/chore-api/push/direct/wake", json=payload)).status_code == 403
        response = await client.put(
            "/chore-api/push/direct/wake", headers=direct_api["headers"], json=payload
        )
        assert response.status_code == 200
        assert response.json() == {"origin": ORIGIN, "registered": True}
        assert ENDPOINT not in response.text
        assert p256dh not in response.text

    with direct_api["factory"]() as db:
        row = db.get(
            NotificationPreference,
            (direct_api["parent_id"], f"direct_wake:{direct_api['auth_id']}"),
        )
        assert row is not None
        assert ENDPOINT in row.settings_json

    monkeypatch.delenv("DIRECT_WAKE_ORIGIN")
    get_settings.cache_clear()
    async with AsyncClient(
        transport=ASGITransport(app=direct_api["app"]),
        base_url="http://testserver",
        cookies=direct_api["cookies"],
    ) as client:
        assert (await client.get("/chore-api/push/direct/wake")).json() == {
            "origin": None,
            "registered": False,
        }
        assert (await client.delete("/chore-api/push/direct/wake")).status_code == 403
        assert (
            await client.delete("/chore-api/push/direct/wake", headers=direct_api["headers"])
        ).status_code == 204
        assert (
            await client.delete("/chore-api/push/direct/wake", headers=direct_api["headers"])
        ).status_code == 204


@pytest.mark.anyio
async def test_registration_rejects_bad_private_fields_without_reflection(
    direct_api, webpush_keys
):
    invalid_values = [
        ("endpoint", "https://attacker.example/upAb3dE5gH7jK9"),
        ("endpoint", ORIGIN + "/topic"),
        ("endpoint", ORIGIN + "/upAb3dE5gH7jK9"),
        ("endpoint", ORIGIN + "/upAb3dE5gH7jK9?up=1#fragment"),
        ("endpoint", ORIGIN + "/upAb3dE5gH7jK_?up=1"),
        ("endpoint", ORIGIN + "/upAb3dE5gH7jK-?up=1"),
        ("endpoint", ORIGIN + "/upAb3dE5gH7jK99?up=1"),
        ("endpoint", ORIGIN + "/upAb3dE5gH7jK9/extra"),
        ("endpoint", ORIGIN + "/upAb3dE5gH7jK9?token=secret"),
        ("p256dh", "private-token-value"),
        ("auth", "private-auth-value"),
        ("binding", "c" * 64),
        ("modules", ["calendar", "admin"]),
        ("modules", []),
    ]
    p256dh, auth = webpush_keys
    async with AsyncClient(
        transport=ASGITransport(app=direct_api["app"]),
        base_url="http://testserver",
        cookies=direct_api["cookies"],
    ) as client:
        for field, value in invalid_values:
            payload = {
                "endpoint": ENDPOINT,
                "p256dh": p256dh,
                "auth": auth,
                "binding": direct_api["binding"],
                "modules": ["calendar"],
            }
            payload[field] = value
            response = await client.put(
                "/chore-api/push/direct/wake", headers=direct_api["headers"], json=payload
            )
            assert response.status_code in {400, 422}
            assert str(value) not in response.text
    with direct_api["factory"]() as db:
        assert db.scalar(
            select(NotificationPreference).where(
                NotificationPreference.module_key.like("direct_wake:%")
            )
        ) is None


def test_operator_origin_validation_is_fail_closed(monkeypatch, tmp_path):
    from app.config import SettingsError

    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'config.db'}")
    monkeypatch.setenv("SECRET_KEY", "x" * 32)
    for origin in (
        "http://push.example.test",
        "https://localhost",
        "https://127.0.0.1",
        "https://push.example.test:8443",
        "https://push.example.test/base",
        "https://push.example.test?query=1",
        "https://ntfy.sh",
        "https://private.ntfy.sh",
        "https://2130706433",
        "https://0x7f000001",
        "https://0177.0.0.1",
        "https://0x7f.0.0.1",
    ):
        monkeypatch.setenv("DIRECT_WAKE_ORIGIN", origin)
        get_settings.cache_clear()
        with pytest.raises(SettingsError):
            get_settings()


@pytest.mark.anyio
async def test_status_is_read_only_for_invalid_registration(direct_api):
    key = f"direct_wake:{direct_api['auth_id']}"
    with direct_api["factory"]() as db:
        db.add(
            NotificationPreference(
                user_id=direct_api["parent_id"],
                module_key=key,
                settings_json='{"malformed":true}',
                updated_at=datetime.now(UTC),
            )
        )
        db.commit()

    async with AsyncClient(
        transport=ASGITransport(app=direct_api["app"]),
        base_url="http://testserver",
        cookies=direct_api["cookies"],
    ) as client:
        response = await client.get("/chore-api/push/direct/wake")
        assert response.status_code == 200
        assert response.json() == {"origin": ORIGIN, "registered": False}
        assert response.headers["cache-control"] == "private, no-store"

    with direct_api["factory"]() as db:
        row = db.get(NotificationPreference, (direct_api["parent_id"], key))
        assert row is not None
        assert row.settings_json == '{"malformed":true}'


@pytest.mark.anyio
async def test_registration_rejects_malformed_and_chunked_oversize_without_echo(direct_api):
    secret = "private-endpoint-and-key-material"

    async def oversized_chunks():
        yield b'{"endpoint":"'
        yield secret.encode() + b'x' * 4096

    async with AsyncClient(
        transport=ASGITransport(app=direct_api["app"]),
        base_url="http://testserver",
        cookies=direct_api["cookies"],
    ) as client:
        malformed = await client.put(
            "/chore-api/push/direct/wake",
            headers=direct_api["headers"],
            content=b'{"endpoint":',
        )
        oversized = await client.put(
            "/chore-api/push/direct/wake",
            headers={**direct_api["headers"], "transfer-encoding": "chunked"},
            content=oversized_chunks(),
        )

    assert malformed.status_code == 422
    assert oversized.status_code == 422
    assert secret not in malformed.text
    assert secret not in oversized.text
