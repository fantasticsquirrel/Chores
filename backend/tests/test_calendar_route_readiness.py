from __future__ import annotations

import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest

import app.main as main


def _configure_isolated_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'readiness.db'}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("LOG_LEVEL", "INFO")
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    main.get_settings.cache_clear()


def test_lifespan_prepares_all_route_contexts_before_serving(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _configure_isolated_settings(tmp_path, monkeypatch)
    app = main.create_app(frontend_dist_dir=tmp_path / "missing-dist")
    events: list[str] = []

    monkeypatch.setattr(
        main, "run_startup_checks", lambda _settings: events.append("checks")
    )
    monkeypatch.setattr(
        main, "initialize_database", lambda _settings: events.append("database")
    )
    monkeypatch.setattr(main, "discovery_catalog", lambda: events.append("catalog"))
    monkeypatch.setattr(
        app,
        "openapi",
        lambda: pytest.fail("route preparation must not generate OpenAPI"),
    )
    iter_route_contexts = main.fastapi_routing.iter_route_contexts

    def route_contexts(routes: object) -> Iterator[object]:
        assert routes is app.routes
        events.append("prepare-start")
        yield from iter_route_contexts(routes)
        events.append("prepare-finished")

    monkeypatch.setattr(main.fastapi_routing, "iter_route_contexts", route_contexts)

    async def run_lifespan() -> None:
        async with app.router.lifespan_context(app):
            events.append("serving")

    asyncio.run(run_lifespan())

    assert events == [
        "checks",
        "database",
        "catalog",
        "prepare-start",
        "prepare-finished",
        "serving",
    ]


def test_route_context_preparation_failure_aborts_startup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _configure_isolated_settings(tmp_path, monkeypatch)
    app = main.create_app(frontend_dist_dir=tmp_path / "missing-dist")
    monkeypatch.setattr(main, "run_startup_checks", lambda _settings: None)
    monkeypatch.setattr(main, "initialize_database", lambda _settings: None)
    monkeypatch.setattr(main, "discovery_catalog", lambda: None)

    def broken_route_contexts(_routes: object) -> Iterator[object]:
        raise RuntimeError("route preparation failed")
        yield

    monkeypatch.setattr(main.fastapi_routing, "iter_route_contexts", broken_route_contexts)

    async def run_lifespan() -> None:
        async with app.router.lifespan_context(app):
            pytest.fail("startup failure must prevent serving")

    with pytest.raises(RuntimeError, match="route preparation failed"):
        asyncio.run(run_lifespan())


def test_route_preparation_uses_public_handler_fallback_for_older_fastapi(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    class EagerRoute:
        def get_route_handler(self) -> object:
            calls.append("prepared")
            return object()

    class PlainRoute:
        pass

    class App:
        routes = [EagerRoute(), PlainRoute()]

    monkeypatch.delattr(main.fastapi_routing, "iter_route_contexts")

    main._prepare_route_contexts(App())

    assert calls == ["prepared"]
