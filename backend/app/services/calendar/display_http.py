from __future__ import annotations

from fastapi import Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from app.schemas.calendar_display import DisplayPolicy
from app.security.audit import request_ip as trusted_request_ip
from app.security.csrf import CSRF_COOKIE_NAME, CSRF_HEADER_NAME
from app.security.sessions import SESSION_COOKIE_NAME
from app.services.calendar.access import CalendarError, fail
from app.services.calendar.display_security import (
    DEVICE_COOKIE_NAME,
    DEVICE_COOKIE_PATH,
    DEVICE_CREDENTIAL_HEADER,
    credential_from_transport,
)


class DisplayRoute(APIRoute):
    """Keep display failures non-cacheable without changing global middleware."""

    def get_route_handler(self):
        original = super().get_route_handler()

        async def protected(request: Request) -> Response:
            try:
                return await original(request)
            except CalendarError as error:
                headers = private_headers()
                if error.code == "rate_limited":
                    headers["Retry-After"] = str(
                        int((error.extra or {}).get("retry_after_seconds", 1))
                    )
                return JSONResponse(
                    status_code=error.status_code,
                    content={
                        "error": {
                            "code": error.code,
                            "message": error.message,
                            **(error.extra or {}),
                        }
                    },
                    headers=headers,
                )
            except RequestValidationError:
                return JSONResponse(
                    status_code=422,
                    content={
                        "error": {
                            "code": "validation_error",
                            "message": "Invalid display request.",
                        }
                    },
                    headers=private_headers(),
                )

        return protected


def request_ip(request: Request) -> str:
    return trusted_request_ip(request)


def private_headers() -> dict[str, str]:
    return {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"}


def rate_limit_response(error: CalendarError) -> JSONResponse:
    retry = int((error.extra or {}).get("retry_after_seconds", 1))
    return JSONResponse(
        status_code=error.status_code,
        content={
            "error": {
                "code": error.code,
                "message": error.message,
                **(error.extra or {}),
            }
        },
        headers={**private_headers(), "Retry-After": str(retry)},
    )


def set_device_credential(
    response: Response, *, credential: str, transport: str, max_age: int
) -> None:
    if transport == "native":
        response.headers[DEVICE_CREDENTIAL_HEADER] = credential
    else:
        response.set_cookie(
            DEVICE_COOKIE_NAME,
            credential,
            secure=True,
            httponly=True,
            samesite="strict",
            path=DEVICE_COOKIE_PATH,
            max_age=max_age,
        )


def default_display_policy(timezone: str) -> DisplayPolicy:
    return DisplayPolicy.model_validate(
        {
            "preset": "today",
            "orientation": "auto",
            "font_scale": "large",
            "member_ids": [],
            "layers": ["events"],
            "theme": "auto",
            "sleep_schedule": {
                "enabled": False,
                "start": "22:00",
                "end": "06:00",
                "timezone": timezone,
            },
            "rotate_presets": [],
            "chime": False,
        }
    )


def device_credential_from_request(request: Request) -> tuple[str, str]:
    ensure_sessionless_device(request)
    return credential_from_transport(
        cookie_value=request.cookies.get(DEVICE_COOKIE_NAME),
        header_value=request.headers.get(DEVICE_CREDENTIAL_HEADER),
    )


def ensure_sessionless_device(request: Request) -> None:
    if (
        request.headers.get("authorization")
        or request.cookies.get(SESSION_COOKIE_NAME)
        or request.cookies.get(CSRF_COOKIE_NAME)
        or request.headers.get(CSRF_HEADER_NAME)
    ):
        fail(
            "not_authenticated",
            "Account/API credentials cannot be mixed with display proof.",
            401,
        )
