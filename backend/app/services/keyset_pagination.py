"""Signed, scope-bound cursors for API keyset pagination."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import struct
from collections.abc import Mapping, Sequence

from app.config import get_settings

_CURSOR_DOMAIN = b"family-manager.keyset-cursor.v2\0"
_SCOPE_DOMAIN = b"family-manager.keyset-scope.v2\0"
_CURSOR_VERSION = 2
_SCOPE_DIGEST_BYTES = hashlib.sha256().digest_size


class InvalidCursor(ValueError):
    """Raised when a cursor is malformed, modified, or used in another scope."""


def encode_cursor(*, scope: Mapping[str, object], key: Sequence[object]) -> str:
    raw = bytes([_CURSOR_VERSION]) + _scope_digest(scope) + _encode_key(key)
    proof = hmac.new(
        get_settings().secret_key.encode("utf-8"),
        _CURSOR_DOMAIN + raw,
        hashlib.sha256,
    ).digest()
    return f"{_base64url(raw)}.{_base64url(proof)}"


def decode_cursor(
    cursor: str,
    *,
    scope: Mapping[str, object],
    key_length: int,
) -> list[object]:
    try:
        body, separator, proof_text = cursor.partition(".")
        if not separator or not body or not proof_text:
            raise ValueError
        raw = _decode_base64url(body)
        supplied_proof = _decode_base64url(proof_text)
        expected_proof = hmac.new(
            get_settings().secret_key.encode("utf-8"),
            _CURSOR_DOMAIN + raw,
            hashlib.sha256,
        ).digest()
        if not hmac.compare_digest(supplied_proof, expected_proof):
            raise ValueError
        digest_end = 1 + _SCOPE_DIGEST_BYTES
        if len(raw) < digest_end or raw[0] != _CURSOR_VERSION:
            raise ValueError
        if not hmac.compare_digest(raw[1:digest_end], _scope_digest(scope)):
            raise ValueError
        return _decode_key(raw[digest_end:], key_length)
    except (UnicodeDecodeError, ValueError, TypeError, struct.error) as exc:
        raise InvalidCursor("Invalid cursor.") from exc


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _decode_base64url(value: str) -> bytes:
    if not value or "=" in value:
        raise ValueError
    decoded = base64.b64decode(
        value + "=" * (-len(value) % 4),
        altchars=b"-_",
        validate=True,
    )
    if _base64url(decoded) != value:
        raise ValueError
    return decoded


def _scope_digest(scope: Mapping[str, object]) -> bytes:
    canonical = json.dumps(
        dict(scope),
        allow_nan=False,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    return hashlib.sha256(_SCOPE_DOMAIN + canonical).digest()


def _encode_key(key: Sequence[object]) -> bytes:
    if len(key) > 255:
        raise ValueError("Cursor key has too many elements.")
    output = bytearray([len(key)])
    for value in key:
        if value is None:
            output.extend(b"n")
        elif value is False:
            output.extend(b"f")
        elif value is True:
            output.extend(b"t")
        elif isinstance(value, int):
            encoded = str(value).encode("ascii")
            if len(encoded) > 255:
                raise ValueError("Cursor integer key is too large.")
            output.extend(b"i" + bytes([len(encoded)]) + encoded)
        elif isinstance(value, float):
            output.extend(b"d" + struct.pack(">d", value))
        elif isinstance(value, str):
            encoded = value.encode("utf-8")
            output.extend(b"s" + len(encoded).to_bytes(4, "big") + encoded)
        else:
            raise TypeError("Cursor keys must contain scalar values.")
    return bytes(output)


def _decode_key(raw: bytes, expected_length: int) -> list[object]:
    if not raw or raw[0] != expected_length:
        raise ValueError
    values: list[object] = []
    offset = 1
    while offset < len(raw):
        kind = raw[offset : offset + 1]
        offset += 1
        if kind == b"n":
            values.append(None)
        elif kind == b"f":
            values.append(False)
        elif kind == b"t":
            values.append(True)
        elif kind == b"i":
            length, offset = _read_length(raw, offset, 1)
            encoded, offset = _read_bytes(raw, offset, length)
            value = int(encoded.decode("ascii"))
            if str(value).encode("ascii") != encoded:
                raise ValueError
            values.append(value)
        elif kind == b"d":
            encoded, offset = _read_bytes(raw, offset, 8)
            values.append(struct.unpack(">d", encoded)[0])
        elif kind == b"s":
            length, offset = _read_length(raw, offset, 4)
            encoded, offset = _read_bytes(raw, offset, length)
            values.append(encoded.decode("utf-8"))
        else:
            raise ValueError
        if len(values) > expected_length:
            raise ValueError
    if len(values) != expected_length:
        raise ValueError
    return values


def _read_length(raw: bytes, offset: int, size: int) -> tuple[int, int]:
    encoded, offset = _read_bytes(raw, offset, size)
    return int.from_bytes(encoded, "big"), offset


def _read_bytes(raw: bytes, offset: int, size: int) -> tuple[bytes, int]:
    end = offset + size
    if end > len(raw):
        raise ValueError
    return raw[offset:end], end


__all__ = ["InvalidCursor", "decode_cursor", "encode_cursor"]
