"""Calendar-only ASGI request byte limits before JSON or multipart parsing."""

from __future__ import annotations

from starlette.responses import JSONResponse

CALENDAR_PATH = "/chore-api/calendar"
MAX_CALENDAR_JSON_BODY = 1024 * 1024
# Leave room for multipart boundaries and the two small metadata fields while
# retaining the ICS owner's exact 2 MiB file limit in the endpoint parser. This
# transport envelope intentionally does not replace that file-level check.
MAX_CALENDAR_MULTIPART_BODY = (2 * 1024 * 1024) + (256 * 1024)
_BODY_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def _is_calendar_path(path: str) -> bool:
    return path == CALENDAR_PATH or path.startswith(f"{CALENDAR_PATH}/")


def _body_limit(path: str) -> int:
    if path.rstrip("/") == f"{CALENDAR_PATH}/imports/preview":
        return MAX_CALENDAR_MULTIPART_BODY
    return MAX_CALENDAR_JSON_BODY


async def _reject(scope, receive, send) -> None:
    response = JSONResponse(
        status_code=413,
        content={
            "error": {
                "code": "file_too_large",
                "message": "Calendar request body exceeds the permitted size.",
            }
        },
        headers={
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "no-referrer",
        },
    )
    await response(scope, receive, send)


class CalendarBodyLimitMiddleware:
    """Bound Calendar bodies, including streams without Content-Length."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        if (
            scope.get("type") != "http"
            or scope.get("method") not in _BODY_METHODS
            or not _is_calendar_path(path)
        ):
            return await self.app(scope, receive, send)

        limit = _body_limit(path)
        try:
            lengths = [
                int(value)
                for key, value in scope.get("headers", [])
                if key.lower() == b"content-length"
            ]
        except ValueError:
            return await _reject(scope, receive, send)
        if (
            any(length < 0 or length > limit for length in lengths)
            or len(set(lengths)) > 1
        ):
            return await _reject(scope, receive, send)

        chunks: list[bytes] = []
        total = 0
        while True:
            event = await receive()
            if event["type"] == "http.disconnect":
                return None
            if event["type"] != "http.request":
                continue
            chunk = event.get("body", b"")
            total += len(chunk)
            if total > limit:
                return await _reject(scope, receive, send)
            chunks.append(chunk)
            if not event.get("more_body", False):
                break

        body = b"".join(chunks)
        delivered = False

        async def replay():
            nonlocal delivered
            if delivered:
                return {"type": "http.request", "body": b"", "more_body": False}
            delivered = True
            return {"type": "http.request", "body": body, "more_body": False}

        return await self.app(scope, replay, send)
