from __future__ import annotations

from io import BytesIO
from typing import Literal
from urllib.parse import urlsplit

import segno

from app.services.calendar.access import fail


PAIRING_PAGE_PATH = "/chore/calendar/displays/pair"
PairingQrFormat = Literal["svg", "png"]


def safe_pairing_qr(
    *,
    verification_url: str,
    request_host: str,
    image_format: PairingQrFormat = "svg",
) -> bytes:
    parsed = urlsplit(verification_url)
    if (
        parsed.scheme != "https"
        or parsed.netloc != request_host
        or parsed.path != PAIRING_PAGE_PATH
        or parsed.query
        or parsed.fragment
        or parsed.username
        or parsed.password
    ):
        fail("validation_error", "Use the same-origin display pairing page.", 422)
    output = BytesIO()
    qr = segno.make(verification_url, error="m", micro=False)
    if image_format == "png":
        qr.save(output, kind="png", scale=5, border=4)
    else:
        qr.save(
            output,
            kind="svg",
            scale=5,
            border=2,
            xmldecl=False,
            svgns=True,
        )
    return output.getvalue()
