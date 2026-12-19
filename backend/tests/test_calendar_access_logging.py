from __future__ import annotations

import logging
from io import StringIO

import pytest
from uvicorn.logging import AccessFormatter

from app.logging_config import _CalendarAccessLogFilter, configure_logging


ACCESS_MESSAGE = '%s - "%s %s HTTP/%s" %d'


def _record(target: object) -> logging.LogRecord:
    return logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        ACCESS_MESSAGE,
        ("127.0.0.1:3210", "POST", target, "2", 403),
        None,
    )


def _format(record: logging.LogRecord) -> str:
    return AccessFormatter(
        "%(client_addr)s %(request_line)s %(status_code)s",
        use_colors=False,
    ).format(record)


def _emit(target: str) -> str:
    access_logger = logging.getLogger("uvicorn.access")
    original_handlers = list(access_logger.handlers)
    original_filters = list(access_logger.filters)
    original_level = access_logger.level
    original_propagate = access_logger.propagate
    original_disabled = access_logger.disabled
    output = StringIO()
    handler = logging.StreamHandler(output)
    handler.setFormatter(
        AccessFormatter(
            "%(client_addr)s %(request_line)s %(status_code)s",
            use_colors=False,
        )
    )
    try:
        access_logger.handlers[:] = [handler]
        access_logger.filters[:] = [_CalendarAccessLogFilter()]
        access_logger.setLevel(logging.INFO)
        access_logger.propagate = False
        access_logger.disabled = False
        access_logger.info(
            ACCESS_MESSAGE,
            "127.0.0.1:3210",
            "POST",
            target,
            "2",
            403,
        )
        return output.getvalue().strip()
    finally:
        access_logger.handlers[:] = original_handlers
        access_logger.filters[:] = original_filters
        access_logger.setLevel(original_level)
        access_logger.propagate = original_propagate
        access_logger.disabled = original_disabled
        handler.close()


@pytest.mark.parametrize(
    ("target", "safe_root"),
    [
        (
            "/chore-api/calendar/events/opaque-api-id?email=private@example.test",
            "/chore-api/calendar",
        ),
        (
            "/chore-api/%63alendar/opaque%2Fevent?token=private-token",
            "/chore-api/calendar",
        ),
        (
            "https://private-user:private-password@example.test"
            "/chore/calendar/opaque-web-id?key=private-key",
            "/chore/calendar",
        ),
        (
            "%2Fchore-api%2Fcalendar%2Fdouble-encoded%252Fid?secret=value",
            "/chore-api/calendar",
        ),
        (
            "https%3A%2F%2Fprivate-host%2Fchore-api%2Fcalendar"
            "%2Fopaque-full-url%3Fcredential%3Dprivate",
            "/chore-api/calendar",
        ),
    ],
)
def test_calendar_access_filter_redacts_full_target_before_uvicorn_formatting(
    target: str, safe_root: str
) -> None:
    rendered = _emit(target)
    assert rendered == (
        f"127.0.0.1:3210 POST {safe_root}/[redacted] "
        "HTTP/2 403 Forbidden"
    )
    for private_value in (
        "opaque-api-id",
        "private@example.test",
        "opaque%2Fevent",
        "private-token",
        "private-user",
        "private-password",
        "opaque-web-id",
        "private-key",
        "double-encoded",
        "secret=value",
        "private-host",
        "opaque-full-url",
        "credential",
    ):
        assert private_value not in rendered


def test_calendar_access_filter_preserves_unrelated_uvicorn_access_record() -> None:
    target = "/chore-api/health/ready?probe=visible"
    record = _record(target)

    assert _CalendarAccessLogFilter().filter(record) is True

    assert record.args[2] == target
    assert _format(record) == (
        "127.0.0.1:3210 POST /chore-api/health/ready?probe=visible "
        "HTTP/2 403 Forbidden"
    )


@pytest.mark.parametrize("arguments", [(), ("unexpected",), {"target": "unexpected"}])
def test_calendar_access_filter_leaves_unrecognized_records_untouched(
    arguments: tuple[object, ...] | dict[str, str]
) -> None:
    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        "unrecognized",
        (),
        None,
    )
    record.args = arguments

    assert _CalendarAccessLogFilter().filter(record) is True
    assert record.args is arguments


def test_configure_logging_registers_calendar_filter_only_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    access_logger = logging.getLogger("uvicorn.access")
    original_filters = list(access_logger.filters)
    monkeypatch.setattr(logging, "basicConfig", lambda **_: None)
    try:
        configure_logging("INFO")
        configure_logging("DEBUG")

        filters = [
            log_filter
            for log_filter in access_logger.filters
            if isinstance(log_filter, _CalendarAccessLogFilter)
        ]
        assert len(filters) == 1
    finally:
        access_logger.filters[:] = original_filters
