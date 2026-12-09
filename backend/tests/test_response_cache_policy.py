from __future__ import annotations

from pathlib import Path

from fastapi import Response
from fastapi.testclient import TestClient

from app import error_handling
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import create_app
from app.models import User
from app.security import hash_password

from household_fixtures import household_with_owner


PRIVATE_NO_STORE = "private, no-store"
PUBLIC_IMMUTABLE = "public, max-age=31536000, immutable"


def _configure_test_settings(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'cache-policy.db'}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("LOG_LEVEL", "INFO")
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()


def _create_dist_tree(tmp_path: Path) -> Path:
    dist_dir = tmp_path / "dist"
    assets_dir = dist_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    (dist_dir / "index.html").write_text("<!doctype html><title>Family Manager</title>", encoding="utf-8")
    (assets_dir / "app-a1b2c3.js").write_text("console.log('ok');", encoding="utf-8")
    return dist_dir


def _seed_parent() -> tuple[str, str]:
    settings = get_settings()
    initialize_database(settings)
    session_factory = get_session_factory(settings.database_url)
    password = "cache-policy-password"
    with session_factory() as session:
        household = household_with_owner(session, name="Cache Policy Home", timezone="UTC")
        # household_with_owner creates the required circular owner relationship;
        # update that fixture actor into a real login without creating extra data.
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        owner.email = "cache-parent@example.com"
        owner.password_hash = hash_password(password)
        session.commit()
    return "cache-parent@example.com", password


def test_default_policy_covers_success_and_handled_framework_errors(tmp_path: Path, monkeypatch) -> None:
    _configure_test_settings(tmp_path, monkeypatch)
    app = create_app(frontend_dist_dir=_create_dist_tree(tmp_path))

    client = TestClient(app)
    try:
        success = client.get("/health")
        not_found = client.get("/not-a-real-route")
        validation = client.post("/chore-api/auth/login", json={})
    finally:
        client.close()

    assert success.status_code == 200
    assert not_found.status_code == 404
    assert validation.status_code == 422
    assert success.headers["cache-control"] == PRIVATE_NO_STORE
    assert not_found.headers["cache-control"] == PRIVATE_NO_STORE
    assert validation.headers["cache-control"] == PRIVATE_NO_STORE


def test_auth_cookie_response_and_csrf_short_circuit_are_never_cacheable(tmp_path: Path, monkeypatch) -> None:
    _configure_test_settings(tmp_path, monkeypatch)
    email, password = _seed_parent()
    app = create_app(frontend_dist_dir=_create_dist_tree(tmp_path))

    client = TestClient(app)
    try:
        login = client.post("/chore-api/auth/login", json={"email": email, "password": password})
        modules = client.get("/chore-api/modules/me")
        csrf_rejection = client.post("/chore-api/auth/logout")
    finally:
        client.close()

    assert login.status_code == 200
    assert "chore_tracker_session=" in login.headers["set-cookie"]
    assert login.headers["cache-control"] == PRIVATE_NO_STORE
    assert modules.status_code == 200
    assert modules.headers["cache-control"] == PRIVATE_NO_STORE
    assert csrf_rejection.status_code == 403
    assert csrf_rejection.headers["cache-control"] == PRIVATE_NO_STORE


def test_unhandled_route_and_middleware_errors_are_never_cacheable(tmp_path: Path, monkeypatch) -> None:
    _configure_test_settings(tmp_path, monkeypatch)
    route_app = create_app(frontend_dist_dir=_create_dist_tree(tmp_path))

    @route_app.get("/chore-api/cache-policy-test/boom")
    def boom() -> None:
        raise RuntimeError("route failed")

    client = TestClient(route_app, raise_server_exceptions=False)
    try:
        route_error = client.get("/chore-api/cache-policy-test/boom")
    finally:
        client.close()

    async def failing_csrf_dispatch(self, request, call_next):  # noqa: ANN001, ARG001
        raise RuntimeError("middleware failed")

    monkeypatch.setattr(error_handling.CsrfProtectionMiddleware, "dispatch", failing_csrf_dispatch)
    middleware_app = create_app(frontend_dist_dir=_create_dist_tree(tmp_path))
    client = TestClient(middleware_app, raise_server_exceptions=False)
    try:
        middleware_error = client.get("/health")
    finally:
        client.close()

    assert route_error.status_code == 500
    assert route_error.headers["cache-control"] == PRIVATE_NO_STORE
    assert middleware_error.status_code == 500
    assert middleware_error.headers["cache-control"] == PRIVATE_NO_STORE


def test_stronger_private_policies_are_preserved_and_only_built_assets_are_public(
    tmp_path: Path, monkeypatch
) -> None:
    _configure_test_settings(tmp_path, monkeypatch)
    app = create_app(frontend_dist_dir=_create_dist_tree(tmp_path))

    client = TestClient(app)
    try:
        recovery = client.get("/chore/reset-password")
        family_tree = client.get("/chore-api/family-tree/people")
        ops = client.get("/ops-api/owner/overview")
        built_asset = client.get("/chore/assets/app-a1b2c3.js")
        asset_fallback = client.get("/chore/assets/missing.js")
    finally:
        client.close()

    assert recovery.headers["cache-control"] == "no-store"
    assert recovery.headers["referrer-policy"] == "no-referrer"
    assert family_tree.headers["cache-control"] == "no-store, private"
    assert family_tree.headers["referrer-policy"] == "no-referrer"
    assert ops.headers["cache-control"] == PRIVATE_NO_STORE
    assert built_asset.headers["cache-control"] == PUBLIC_IMMUTABLE
    assert asset_fallback.headers["cache-control"] == PRIVATE_NO_STORE


def test_cookie_and_error_override_public_asset_headers(tmp_path: Path, monkeypatch) -> None:
    _configure_test_settings(tmp_path, monkeypatch)
    app = create_app(frontend_dist_dir=tmp_path / "absent-dist")

    @app.get("/chore/assets/cookie.js")
    def cookie() -> Response:
        response = Response(headers={"Cache-Control": PUBLIC_IMMUTABLE})
        response.set_cookie("synthetic", "test")
        return response

    @app.get("/chore/assets/failure.js")
    def missing() -> Response:
        return Response(status_code=404, headers={"Cache-Control": PUBLIC_IMMUTABLE})

    client = TestClient(app)
    try:
        for path in ("cookie.js", "failure.js"):
            assert client.get(f"/chore/assets/{path}").headers["cache-control"] == PRIVATE_NO_STORE
    finally:
        client.close()
