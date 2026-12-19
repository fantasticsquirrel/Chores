from __future__ import annotations

import logging
from pathlib import Path
from urllib.parse import quote

import pytest
from fastapi import FastAPI, Response
from fastapi.testclient import TestClient
from pydantic import BaseModel, ConfigDict, Field

from app.config import get_settings
from app.db import get_engine, get_session_factory
from app.error_handling import register_exception_handlers
from app.main import create_app
from app.security.calendar_limits import (
    MAX_CALENDAR_JSON_BODY,
    MAX_CALENDAR_MULTIPART_BODY,
)
from app.security.csrf import CSRF_COOKIE_NAME, CSRF_HEADER_NAME
from app.security.sessions import SESSION_COOKIE_NAME


CALENDAR_ROOT = "/chore-api/calendar"
PRIVATE_HEADERS = {
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
}


class _PrivateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    private_notes: str = Field(max_length=8)


@pytest.fixture
def calendar_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    database_path = tmp_path / "calendar-http.sqlite"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{database_path}")
    monkeypatch.setenv("SECRET_KEY", "h" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    get_session_factory.cache_clear()
    get_engine.cache_clear()

    app = create_app(frontend_dist_dir=tmp_path / "missing-dist")

    @app.post(
        f"{CALENDAR_ROOT}/http-privacy/validate",
        name="calendar_http_validate",
    )
    def validate_private_input(_: _PrivateInput) -> dict[str, bool]:
        return {"accepted": True}

    @app.get(
        f"{CALENDAR_ROOT}/http-privacy/failure/{{opaque_id}}",
        name="calendar_http_failure",
    )
    def fail_with_private_state(opaque_id: str) -> None:
        raise RuntimeError(f"private calendar state: {opaque_id}")

    @app.get(
        f"{CALENDAR_ROOT}/http-privacy/not-modified",
        name="calendar_http_not_modified",
    )
    def not_modified() -> Response:
        return Response(status_code=304)

    yield app

    get_settings.cache_clear()
    get_session_factory.cache_clear()
    get_engine.cache_clear()


def _assert_private(response) -> None:
    for name, value in PRIVATE_HEADERS.items():
        assert response.headers[name] == value


def test_calendar_validation_has_safe_schema_fields_and_never_echoes_input(
    calendar_app: FastAPI,
) -> None:
    private_value = "private-note-that-must-not-return"
    arbitrary_key = "submitted-secret-field-name"

    with TestClient(calendar_app, raise_server_exceptions=False) as client:
        response = client.post(
            f"{CALENDAR_ROOT}/http-privacy/validate",
            json={"private_notes": private_value, arbitrary_key: "hidden-value"},
        )

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "validation_error",
            "message": "Invalid calendar request.",
            "field_errors": [
                {
                    "field": "private_notes",
                    "code": "too_long",
                    "message": "Value is too long.",
                }
            ],
        }
    }
    _assert_private(response)
    assert private_value not in response.text
    assert arbitrary_key not in response.text
    assert "hidden-value" not in response.text


def test_calendar_exception_is_contained_and_logs_only_safe_metadata(
    calendar_app: FastAPI, caplog: pytest.LogCaptureFixture
) -> None:
    rejected_path_component = "opaque-private-event-id"
    rejected_query = "private-query@example.test"
    caplog.set_level(logging.INFO, logger="app.error_handling")

    error_logger = logging.getLogger("app.error_handling")
    try:
        with TestClient(calendar_app) as client:
            error_logger.addHandler(caplog.handler)
            response = client.get(
                f"{CALENDAR_ROOT}/http-privacy/failure/{rejected_path_component}",
                params={"search": rejected_query},
                headers={"X-Request-ID": "caller-supplied-private-id"},
            )
    finally:
        error_logger.removeHandler(caplog.handler)

    assert response.status_code == 500
    assert response.json()["error"] == {
        "code": "service_unavailable",
        "message": "Calendar service is temporarily unavailable.",
        "request_id": response.headers["X-Request-ID"],
    }
    _assert_private(response)
    assert "calendar.request_failed" in caplog.text
    assert "route=calendar_http_failure" in caplog.text
    assert "exception_type=RuntimeError" in caplog.text
    assert rejected_path_component not in caplog.text
    assert rejected_query not in caplog.text
    assert quote(rejected_query, safe="") not in caplog.text
    assert "caller-supplied-private-id" not in caplog.text
    assert rejected_path_component not in response.text


def test_calendar_304_and_account_csrf_denial_are_always_private(
    calendar_app: FastAPI,
) -> None:
    with TestClient(calendar_app, raise_server_exceptions=False) as client:
        not_modified = client.get(
            f"{CALENDAR_ROOT}/http-privacy/not-modified"
        )
        client.cookies.set(SESSION_COOKIE_NAME, "synthetic-account-session", path="/")
        denied = client.post(
            f"{CALENDAR_ROOT}/display/pair",
            json={"device_challenge": "not-account-authority"},
        )
        csrf = "synthetic-csrf-token"
        client.cookies.set(CSRF_COOKIE_NAME, csrf, path="/")
        mixed_authority = client.post(
            f"{CALENDAR_ROOT}/display/feed",
            headers={CSRF_HEADER_NAME: csrf},
            json={"display_id": "synthetic-display"},
        )

    assert not_modified.status_code == 304
    _assert_private(not_modified)
    assert denied.status_code == 403
    assert denied.json() == {"detail": "CSRF token missing or invalid."}
    _assert_private(denied)
    assert mixed_authority.status_code == 401
    assert mixed_authority.json()["error"]["code"] == "not_authenticated"
    _assert_private(mixed_authority)


def test_account_csrf_is_checked_before_calendar_content_length_limit(
    calendar_app: FastAPI,
) -> None:
    with TestClient(calendar_app, raise_server_exceptions=False) as client:
        client.cookies.set(SESSION_COOKIE_NAME, "synthetic-account-session", path="/")
        response = client.post(
            f"{CALENDAR_ROOT}/events",
            content=b"{}",
            headers={"Content-Length": str(MAX_CALENDAR_JSON_BODY + 1)},
        )

    assert response.status_code == 403
    assert response.json() == {"detail": "CSRF token missing or invalid."}
    _assert_private(response)


def test_calendar_content_length_and_multipart_limits_return_safe_413(
    calendar_app: FastAPI,
) -> None:
    with TestClient(calendar_app, raise_server_exceptions=False) as client:
        declared = client.post(
            f"{CALENDAR_ROOT}/events",
            content=b"{}",
            headers={"Content-Length": str(MAX_CALENDAR_JSON_BODY + 1)},
        )
        multipart = client.post(
            f"{CALENDAR_ROOT}/imports/preview",
            data={"operation_id": "synthetic-op", "default_timezone": "UTC"},
            files={
                "file": (
                    "calendar.ics",
                    b"x" * (MAX_CALENDAR_MULTIPART_BODY + 1),
                    "text/calendar",
                )
            },
        )

    for response in (declared, multipart):
        assert response.status_code == 413
        assert response.json() == {
            "error": {
                "code": "file_too_large",
                "message": "Calendar request body exceeds the permitted size.",
            }
        }
        _assert_private(response)


async def _asgi_request(
    app: FastAPI, *, path: str, chunks: list[bytes]
) -> tuple[int, dict[str, str], bytes]:
    events = [
        {
            "type": "http.request",
            "body": chunk,
            "more_body": index < len(chunks) - 1,
        }
        for index, chunk in enumerate(chunks)
    ]
    sent: list[dict] = []

    async def receive() -> dict:
        if events:
            return events.pop(0)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "client": ("127.0.0.1", 12345),
        "server": ("testserver", 443),
    }
    await app(scope, receive, send)
    start = next(message for message in sent if message["type"] == "http.response.start")
    body = b"".join(
        message.get("body", b"")
        for message in sent
        if message["type"] == "http.response.body"
    )
    headers = {
        key.decode("latin1"): value.decode("latin1")
        for key, value in start["headers"]
    }
    return start["status"], headers, body


@pytest.mark.anyio
async def test_calendar_chunked_body_counts_all_chunks(
    calendar_app: FastAPI,
) -> None:
    chunk = b"x" * ((MAX_CALENDAR_JSON_BODY // 2) + 1)
    status, headers, body = await _asgi_request(
        calendar_app,
        path=f"{CALENDAR_ROOT}/events",
        chunks=[chunk, chunk],
    )

    assert status == 413
    assert b"file_too_large" in body
    assert headers["cache-control"] == "private, no-store"
    assert headers["referrer-policy"] == "no-referrer"


def test_non_calendar_native_push_validation_convention_is_unchanged() -> None:
    class _PushInput(BaseModel):
        endpoint: str = Field(min_length=8)

    app = FastAPI()
    register_exception_handlers(app)

    @app.post("/chore-api/push/native/synthetic")
    def validate_push(_: _PushInput) -> dict[str, bool]:
        return {"accepted": True}

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post(
            "/chore-api/push/native/synthetic",
            json={"endpoint": "secret"},
        )

    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid native push details."}
