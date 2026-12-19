from __future__ import annotations

import logging
from urllib.parse import unquote, urlsplit


_CALENDAR_ACCESS_FILTER_ATTRIBUTE = "_calendar_access_log_sanitizer"
_CALENDAR_ACCESS_ROOTS = (
    "/chore-api/calendar",
    "/chore/calendar",
)


def _decoded_url_path(target: str) -> str:
    previous = target
    for _ in range(len(target) + 1):
        decoded = unquote(previous)
        if decoded == previous:
            break
        previous = decoded
    try:
        return urlsplit(previous).path
    except ValueError:
        return ""


def _calendar_access_root(target: str) -> str | None:
    path = _decoded_url_path(target)
    for root in _CALENDAR_ACCESS_ROOTS:
        if path == root or path.startswith(f"{root}/"):
            return root
    return None


class _CalendarAccessLogFilter(logging.Filter):
    _calendar_access_log_sanitizer = True

    def filter(self, record: logging.LogRecord) -> bool:
        arguments = record.args
        if not isinstance(arguments, tuple) or len(arguments) != 5:
            return True
        target = arguments[2]
        if not isinstance(target, str):
            return True
        root = _calendar_access_root(target)
        if root is None:
            return True
        record.args = (*arguments[:2], f"{root}/[redacted]", *arguments[3:])
        return True


def _configure_calendar_access_logging() -> None:
    access_logger = logging.getLogger("uvicorn.access")
    if any(
        getattr(log_filter, _CALENDAR_ACCESS_FILTER_ATTRIBUTE, False)
        for log_filter in access_logger.filters
    ):
        return
    access_logger.addFilter(_CalendarAccessLogFilter())


def configure_logging(level: str) -> None:
    """Configure process-wide logging defaults."""
    logging.basicConfig(
        level=getattr(logging, level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        force=True,
    )
    _configure_calendar_access_logging()
