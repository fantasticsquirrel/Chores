from __future__ import annotations

import re
import socket
from collections.abc import Callable
from typing import Any

from app.services.recipes.transport_errors import (
    PublicHttpResponseError,
    PublicResponseTooLargeError,
    PublicTransportError,
    PublicTransportTimeoutError,
)

MAX_RESPONSE_HEADER_BYTES = 64 * 1024
MAX_CHUNK_LINE_BYTES = 1_024
MAX_CHUNK_COUNT = 8_192
MAX_NUMERIC_FIELD_DIGITS = 20
READ_SIZE = 8 * 1024
HEADER_NAME = re.compile(rb"^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")
CHARSET = re.compile(
    r'(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]*))',
    re.IGNORECASE,
)
SAFE_CHARSET_ALIASES = {
    "ascii": "ascii",
    "cp1252": "windows-1252",
    "iso-8859-1": "iso-8859-1",
    "iso8859-1": "iso-8859-1",
    "latin-1": "iso-8859-1",
    "latin1": "iso-8859-1",
    "us-ascii": "ascii",
    "utf-8": "utf-8",
    "utf8": "utf-8",
    "utf_8": "utf-8",
    "windows-1252": "windows-1252",
}


class SocketReader:
    def __init__(
        self,
        connected_socket: Any,
        *,
        deadline: float,
        monotonic: Callable[[], float],
    ) -> None:
        self.socket = connected_socket
        self.deadline = deadline
        self.monotonic = monotonic
        self.buffer = bytearray()

    def _remaining(self) -> float:
        remaining = self.deadline - self.monotonic()
        if remaining <= 0:
            raise PublicTransportTimeoutError("Recipe URL request timed out.")
        return remaining

    def _receive(self, size: int) -> bytes:
        self.socket.settimeout(self._remaining())
        try:
            value = self.socket.recv(size)
        except (socket.timeout, TimeoutError) as exc:
            raise PublicTransportTimeoutError("Recipe URL request timed out.") from exc
        except OSError as exc:
            raise PublicTransportError("Recipe URL response failed.") from exc
        self._remaining()
        return value

    def read_until(self, marker: bytes, *, limit: int) -> bytes:
        while True:
            marker_index = self.buffer.find(marker)
            if marker_index >= 0:
                end = marker_index + len(marker)
                if end > limit:
                    raise PublicHttpResponseError(
                        "Recipe URL response field is too large."
                    )
                value = bytes(self.buffer[:end])
                del self.buffer[:end]
                return value
            if len(self.buffer) >= limit:
                raise PublicHttpResponseError("Recipe URL response headers are too large.")
            chunk = self._receive(min(READ_SIZE, limit - len(self.buffer)))
            if not chunk:
                raise PublicHttpResponseError("Recipe URL response ended unexpectedly.")
            self.buffer.extend(chunk)

    def read_exact(self, size: int) -> bytes:
        self._remaining()
        while len(self.buffer) < size:
            chunk = self._receive(min(READ_SIZE, size - len(self.buffer)))
            if not chunk:
                raise PublicHttpResponseError("Recipe URL response ended unexpectedly.")
            self.buffer.extend(chunk)
        value = bytes(self.buffer[:size])
        del self.buffer[:size]
        return value

    def read_to_eof(self, *, max_bytes: int) -> bytes:
        self._remaining()
        body = bytearray(self.buffer)
        self.buffer.clear()
        if len(body) > max_bytes:
            raise PublicResponseTooLargeError("Recipe URL response is too large.")
        while True:
            chunk = self._receive(min(READ_SIZE, max_bytes - len(body) + 1))
            if not chunk:
                return bytes(body)
            body.extend(chunk)
            if len(body) > max_bytes:
                raise PublicResponseTooLargeError("Recipe URL response is too large.")


def read_response_head(reader: SocketReader) -> tuple[int, dict[str, list[str]]]:
    raw_head = reader.read_until(b"\r\n\r\n", limit=MAX_RESPONSE_HEADER_BYTES)
    lines = raw_head[:-4].split(b"\r\n")
    if not lines:
        raise PublicHttpResponseError("Recipe URL response is invalid.")
    status_parts = lines[0].split(b" ", 2)
    if (
        len(status_parts) < 2
        or status_parts[0] not in {b"HTTP/1.0", b"HTTP/1.1"}
        or len(status_parts[1]) != 3
        or not status_parts[1].isdigit()
    ):
        raise PublicHttpResponseError("Recipe URL response is invalid.")

    headers: dict[str, list[str]] = {}
    for line in lines[1:]:
        name, separator, value = line.partition(b":")
        if (
            not separator
            or not HEADER_NAME.fullmatch(name)
            or value.startswith((b"\r", b"\n"))
            or any(byte < 32 and byte != 9 for byte in value)
            or 127 in value
        ):
            raise PublicHttpResponseError("Recipe URL response headers are invalid.")
        normalized_name = name.decode("ascii").lower()
        headers.setdefault(normalized_name, []).append(
            value.decode("latin-1").strip()
        )
    return int(status_parts[1]), headers


def read_response_body(
    reader: SocketReader,
    headers: dict[str, list[str]],
    *,
    max_bytes: int,
) -> bytes:
    content_encodings = header_tokens(headers, "content-encoding")
    if content_encodings and content_encodings != ["identity"]:
        raise PublicHttpResponseError("Encoded recipe URL responses are not allowed.")

    transfer_encodings = header_tokens(headers, "transfer-encoding")
    content_lengths = headers.get("content-length", [])
    if transfer_encodings:
        if transfer_encodings != ["chunked"] or content_lengths:
            raise PublicHttpResponseError("Recipe URL response framing is invalid.")
        return read_chunked_body(reader, max_bytes=max_bytes)

    if content_lengths:
        if len(set(content_lengths)) != 1:
            raise PublicHttpResponseError("Recipe URL response length is invalid.")
        content_length = bounded_content_length(
            content_lengths[0],
            max_bytes=max_bytes,
        )
        return reader.read_exact(content_length)

    return reader.read_to_eof(max_bytes=max_bytes)


def read_chunked_body(reader: SocketReader, *, max_bytes: int) -> bytes:
    body = bytearray()
    for _ in range(MAX_CHUNK_COUNT):
        chunk_line = reader.read_until(b"\r\n", limit=MAX_CHUNK_LINE_BYTES)[:-2]
        raw_size = chunk_line.partition(b";")[0].strip()
        if not raw_size or len(raw_size) > 16 or any(
            value not in b"0123456789abcdefABCDEF" for value in raw_size
        ):
            raise PublicHttpResponseError("Recipe URL chunk framing is invalid.")
        chunk_size = int(raw_size, 16)
        if chunk_size == 0:
            read_trailers(reader)
            return bytes(body)
        if len(body) + chunk_size > max_bytes:
            raise PublicResponseTooLargeError("Recipe URL response is too large.")
        body.extend(reader.read_exact(chunk_size))
        if reader.read_exact(2) != b"\r\n":
            raise PublicHttpResponseError("Recipe URL chunk framing is invalid.")
    raise PublicHttpResponseError("Recipe URL response has too many chunks.")


def read_trailers(reader: SocketReader) -> None:
    total = 0
    while True:
        trailer = reader.read_until(b"\r\n", limit=MAX_RESPONSE_HEADER_BYTES)
        total += len(trailer)
        if total > MAX_RESPONSE_HEADER_BYTES:
            raise PublicHttpResponseError("Recipe URL response trailers are too large.")
        if trailer == b"\r\n":
            return


def header_tokens(headers: dict[str, list[str]], name: str) -> list[str]:
    return [
        token.strip().lower()
        for value in headers.get(name, [])
        for token in value.split(",")
        if token.strip()
    ]


def bounded_content_length(raw_value: str, *, max_bytes: int) -> int:
    if (
        not raw_value
        or len(raw_value) > MAX_NUMERIC_FIELD_DIGITS
        or not raw_value.isascii()
        or not raw_value.isdigit()
    ):
        raise PublicHttpResponseError("Recipe URL response length is invalid.")

    normalized = raw_value.lstrip("0") or "0"
    maximum = str(max_bytes)
    if len(normalized) > len(maximum) or (
        len(normalized) == len(maximum) and normalized > maximum
    ):
        raise PublicResponseTooLargeError("Recipe URL response is too large.")
    return int(normalized)


def response_charset(headers: dict[str, list[str]]) -> str:
    content_types = headers.get("content-type", [])
    if not content_types:
        return "utf-8"
    match = CHARSET.search(content_types[-1])
    if match is None:
        return "utf-8"
    charset = (match.group(1) or match.group(2) or "").strip()
    if not charset or len(charset) > 64:
        return "utf-8"
    return SAFE_CHARSET_ALIASES.get(charset.lower(), "utf-8")
