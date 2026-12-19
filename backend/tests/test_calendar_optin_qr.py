from __future__ import annotations

import struct

import pytest
from pydantic import ValidationError
from starlette.requests import Request

from app.api.calendar_display import calendar_display_pair_qr
from app.schemas.calendar_display import DisplayQrRequest
from app.services.calendar.access import CalendarError
from app.services.calendar.display_qr import PAIRING_PAGE_PATH, safe_pairing_qr


SAFE_URL = f"https://family.example{PAIRING_PAGE_PATH}"


def _request(*, transport: str | None = None, host: str = "family.example") -> Request:
    headers = [(b"host", host.encode())]
    if transport is not None:
        headers.append((b"x-calendar-display-transport", transport.encode()))
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "POST",
            "scheme": "https",
            "path": "/chore-api/calendar/display/pair/qr",
            "raw_path": b"/chore-api/calendar/display/pair/qr",
            "query_string": b"",
            "headers": headers,
            "client": ("127.0.0.1", 1234),
            "server": (host, 443),
        }
    )


def test_qr_route_keeps_web_svg_and_returns_bounded_native_png() -> None:
    payload = DisplayQrRequest(verification_origin=SAFE_URL)
    web = calendar_display_pair_qr(payload, _request())
    native = calendar_display_pair_qr(payload, _request(transport="native"))

    assert web.headers["content-type"].startswith("image/svg+xml")
    assert web.body.lstrip().startswith(b"<svg")
    assert native.headers["content-type"].startswith("image/png")
    assert native.body.startswith(b"\x89PNG\r\n\x1a\n")
    width, height = struct.unpack(">II", native.body[16:24])
    assert 21 <= width == height <= 512
    assert len(native.body) < 256_000
    assert web.headers["cache-control"] == "private, no-store"
    assert native.headers["cache-control"] == "private, no-store"


@pytest.mark.parametrize(
    "unsafe_url,request_host",
    [
        (f"http://family.example{PAIRING_PAGE_PATH}", "family.example"),
        (SAFE_URL, "other.example"),
        (f"https://user:pass@family.example{PAIRING_PAGE_PATH}", "family.example"),
        (f"{SAFE_URL}?code=ABCDEFGH", "family.example"),
        (f"{SAFE_URL}#challenge", "family.example"),
        ("https://family.example/chore/calendar", "family.example"),
    ],
)
def test_qr_rejects_non_https_cross_host_or_secret_bearing_urls(
    unsafe_url: str, request_host: str
) -> None:
    with pytest.raises(CalendarError) as rejected:
        safe_pairing_qr(
            verification_url=unsafe_url,
            request_host=request_host,
            image_format="png",
        )
    assert rejected.value.code == "validation_error"


def test_qr_request_contract_has_no_field_for_pairing_secrets() -> None:
    with pytest.raises(ValidationError):
        DisplayQrRequest.model_validate(
            {
                "verification_origin": SAFE_URL,
                "user_code": "ABCDEFGH",
                "pairing_id": "pair-secret",
                "challenge": "challenge-secret",
            }
        )
