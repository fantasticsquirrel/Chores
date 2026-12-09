from __future__ import annotations

import pytest
from fastapi import HTTPException

from app.schemas.recipes import CreateRecipeRequest
from app.services.recipes.importer import (
    RECIPE_IMPORT_TRANSPORT,
    fetch_recipe_payload_from_url,
    recipe_payload_from_html,
)
from app.services.recipes.public_transport import PublicHttpResponse, PublicTransportError


def test_recipe_importer_blocks_localhost_before_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_resolver(*args: object, **kwargs: object) -> object:
        raise AssertionError("DNS should not be called for blocked hosts")

    monkeypatch.setattr(RECIPE_IMPORT_TRANSPORT, "_resolver", fail_resolver)

    with pytest.raises(HTTPException) as exc:
        fetch_recipe_payload_from_url("http://localhost/secret")

    assert exc.value.status_code == 400
    assert "not allowed" in str(exc.value.detail)


@pytest.mark.parametrize(
    "url",
    [
        "ftp://example.com/recipe",
        "http://127.0.0.1/recipe",
        "http://10.0.0.5/recipe",
        "http://169.254.169.254/latest/meta-data",
        "http://[::1]/recipe",
    ],
)
def test_recipe_importer_rejects_unsafe_urls_without_fetch(url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_resolver(*args: object, **kwargs: object) -> object:
        raise AssertionError("DNS should not be called for unsafe URLs")

    monkeypatch.setattr(RECIPE_IMPORT_TRANSPORT, "_resolver", fail_resolver)

    with pytest.raises(HTTPException):
        fetch_recipe_payload_from_url(url)


def test_recipe_importer_blocks_private_dns_resolution(monkeypatch: pytest.MonkeyPatch) -> None:
    def private_dns(*args: object, **kwargs: object) -> list[str]:
        return ["192.168.1.10"]

    def fail_connect(*args: object, **kwargs: object) -> object:
        raise AssertionError("private DNS answers must not be connected")

    monkeypatch.setattr(RECIPE_IMPORT_TRANSPORT, "_resolver", private_dns)
    monkeypatch.setattr(RECIPE_IMPORT_TRANSPORT, "_connection_factory", fail_connect)

    with pytest.raises(HTTPException) as exc:
        fetch_recipe_payload_from_url("https://recipes.example.test/soup")

    assert exc.value.status_code == 400


def test_recipe_importer_converts_network_errors_to_bad_request(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_fetch(*args: object, **kwargs: object) -> object:
        raise PublicTransportError("boom")

    monkeypatch.setattr("app.services.recipes.importer.RECIPE_IMPORT_TRANSPORT.fetch", fake_fetch)

    with pytest.raises(HTTPException) as exc:
        fetch_recipe_payload_from_url("https://example.com/recipe")

    assert exc.value.status_code == 400
    assert exc.value.detail == "Could not fetch recipe URL."


def test_recipe_importer_network_toggle_fails_closed_before_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RECIPE_URL_IMPORTS_ENABLED", "false")

    def fail_fetch(*args: object, **kwargs: object) -> object:
        raise AssertionError("disabled network imports must not use transport")

    monkeypatch.setattr("app.services.recipes.importer.RECIPE_IMPORT_TRANSPORT.fetch", fail_fetch)

    with pytest.raises(HTTPException) as exc:
        fetch_recipe_payload_from_url("https://recipes.example.test/soup")

    assert exc.value.status_code == 503
    assert exc.value.detail == "Recipe URL imports are disabled."


def test_recipe_importer_happy_path_parses_bounded_transport_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    html = b'''<script type="application/ld+json">{"@type":"Recipe","name":"Pinned Soup"}</script>'''
    calls: list[tuple[str, int, int, dict[str, str]]] = []

    def fake_fetch(
        url: str,
        *,
        timeout_seconds: int,
        max_bytes: int,
        headers: dict[str, str],
    ) -> PublicHttpResponse:
        calls.append((url, timeout_seconds, max_bytes, headers))
        return PublicHttpResponse(status_code=200, body=html, charset="utf-8")

    monkeypatch.delenv("RECIPE_URL_IMPORTS_ENABLED", raising=False)
    monkeypatch.setattr("app.services.recipes.importer.RECIPE_IMPORT_TRANSPORT.fetch", fake_fetch)

    payload = fetch_recipe_payload_from_url("https://recipes.example.test/soup")

    assert payload.title == "Pinned Soup"
    assert calls == [
        (
            "https://recipes.example.test/soup",
            10,
            2_000_000,
            {"User-Agent": "FamilyManagerRecipeImporter/1.0"},
        )
    ]


def test_recipe_importer_maps_unexpected_mock_charset_to_bad_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fake_fetch(*args: object, **kwargs: object) -> PublicHttpResponse:
        return PublicHttpResponse(
            status_code=200,
            body=b"<html></html>",
            charset="x-unexpected-codec",
        )

    monkeypatch.delenv("RECIPE_URL_IMPORTS_ENABLED", raising=False)
    monkeypatch.setattr(
        "app.services.recipes.importer.RECIPE_IMPORT_TRANSPORT.fetch",
        fake_fetch,
    )

    with pytest.raises(HTTPException) as exc:
        fetch_recipe_payload_from_url("https://recipes.example.test/soup")

    assert exc.value.status_code == 400
    assert exc.value.detail == "Could not fetch recipe URL."


def test_recipe_json_ld_parser_maps_recipe_payload() -> None:
    html = '''<html><script type="application/ld+json">{"@type":"Recipe","name":"Soup","description":"Warm","recipeYield":"4 servings","recipeIngredient":["1 cup broth"],"recipeInstructions":[{"text":"Simmer."}]}</script></html>'''

    payload = recipe_payload_from_html(html, "https://example.com/soup")

    assert isinstance(payload, CreateRecipeRequest)
    assert payload.title == "Soup"
    assert payload.servings == 4
    assert payload.ingredients[0].item == "1 cup broth"
    assert payload.steps[0].instruction == "Simmer."
