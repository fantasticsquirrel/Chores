from __future__ import annotations

import ssl
import subprocess  # noqa: F401 - preserve resolver monkeypatch seam.
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.services.recipes.response_reader import (
    CHARSET,
    MAX_CHUNK_COUNT,
    MAX_CHUNK_LINE_BYTES,
    MAX_NUMERIC_FIELD_DIGITS,
    MAX_RESPONSE_HEADER_BYTES,
    READ_SIZE,
    SAFE_CHARSET_ALIASES,
    SocketReader,
    bounded_content_length,
    header_tokens,
    read_chunked_body,
    read_response_body,
    read_response_head,
    read_trailers,
    response_charset,
)
from app.services.recipes.target_policy import (
    BLOCKED_IPV4_NETWORKS,
    BLOCKED_IPV6_NETWORKS,
    HEADER_NAME as REQUEST_HEADER_NAME,
    HOST_LABEL,
    MAX_RESOLVED_ADDRESSES,
    MAX_URL_LENGTH,
    PUBLIC_IPV6_UNICAST,
    RESOLVER_SCRIPT,
    RequestTarget,
    connect_numeric,
    normalize_hostname,
    parse_request_target,
    render_request,
    require_public_address,
    resolve_addresses_bounded,
)
from app.services.recipes.transport_errors import (
    PublicDnsResolutionLimitError,
    PublicHttpResponseError,
    PublicRedirectError,
    PublicResponseTooLargeError,
    PublicTransportCapacityError,
    PublicTransportError,
    PublicTransportTimeoutError,
    PublicUrlPolicyError,
)

MAX_PUBLIC_TRANSPORT_CONCURRENCY = 4
_GLOBAL_LIMITER = threading.BoundedSemaphore(MAX_PUBLIC_TRANSPORT_CONCURRENCY)

# Retain the established module-level names for callers and focused tests while
# the implementation lives in cohesive lower-level modules.
_READ_SIZE = READ_SIZE
_HOST_LABEL = HOST_LABEL
_HEADER_NAME = REQUEST_HEADER_NAME
_CHARSET = CHARSET
_PUBLIC_IPV6_UNICAST = PUBLIC_IPV6_UNICAST
_BLOCKED_IPV4_NETWORKS = BLOCKED_IPV4_NETWORKS
_BLOCKED_IPV6_NETWORKS = BLOCKED_IPV6_NETWORKS
_SAFE_CHARSET_ALIASES = SAFE_CHARSET_ALIASES
_RESOLVER_SCRIPT = RESOLVER_SCRIPT
_RequestTarget = RequestTarget
_SocketReader = SocketReader
_parse_request_target = parse_request_target
_normalize_hostname = normalize_hostname
_require_public_address = require_public_address
_render_request = render_request
_read_response_head = read_response_head
_read_response_body = read_response_body
_read_chunked_body = read_chunked_body
_read_trailers = read_trailers
_header_tokens = header_tokens
_bounded_content_length = bounded_content_length
_response_charset = response_charset


@dataclass(frozen=True)
class PublicHttpResponse:
    status_code: int
    body: bytes
    charset: str


class PublicOnlyHttpTransport:
    """Small HTTP GET transport that only connects to validated public IPs."""

    def __init__(
        self,
        *,
        resolver: Callable[[str, int, float], Sequence[str]] = resolve_addresses_bounded,
        connection_factory: Callable[[tuple[str, int], float], Any] = connect_numeric,
        tls_context_factory: Callable[[], Any] | None = None,
        monotonic: Callable[[], float] = time.monotonic,
        concurrency_limiter: Any = _GLOBAL_LIMITER,
    ) -> None:
        self._resolver = resolver
        self._connection_factory = connection_factory
        self._tls_context_factory = tls_context_factory or ssl.create_default_context
        self._monotonic = monotonic
        self._concurrency_limiter = concurrency_limiter

    def fetch(
        self,
        url: str,
        *,
        timeout_seconds: int,
        max_bytes: int,
        headers: Mapping[str, str] | None = None,
    ) -> PublicHttpResponse:
        if timeout_seconds <= 0 or max_bytes <= 0:
            raise ValueError("Transport limits must be positive.")
        deadline = self._monotonic() + timeout_seconds
        target = _parse_request_target(url)
        acquired = self._concurrency_limiter.acquire(blocking=False)
        if not acquired:
            raise PublicTransportCapacityError("Recipe URL importer is busy.")
        try:
            return self._fetch_with_capacity(
                target,
                deadline=deadline,
                max_bytes=max_bytes,
                headers=headers or {},
            )
        finally:
            self._concurrency_limiter.release()

    def _remaining(self, deadline: float) -> float:
        remaining = deadline - self._monotonic()
        if remaining <= 0:
            raise PublicTransportTimeoutError("Recipe URL request timed out.")
        return remaining

    def _fetch_with_capacity(
        self,
        target: _RequestTarget,
        *,
        deadline: float,
        max_bytes: int,
        headers: Mapping[str, str],
    ) -> PublicHttpResponse:
        addresses = self._resolve_and_validate(target, deadline)
        raw_socket: Any | None = None
        connected_socket: Any | None = None
        try:
            try:
                raw_socket = self._connection_factory(
                    (addresses[0], target.port),
                    self._remaining(deadline),
                )
            except PublicTransportError:
                raise
            except (OSError, TimeoutError) as exc:
                raise PublicTransportError("Recipe URL connection failed.") from exc
            connected_socket = raw_socket
            raw_socket.settimeout(self._remaining(deadline))
            if target.scheme == "https":
                context = self._tls_context_factory()
                if not getattr(context, "check_hostname", False) or getattr(
                    context, "verify_mode", None
                ) != ssl.CERT_REQUIRED:
                    raise PublicTransportError("TLS verification is not enabled.")
                raw_socket.settimeout(self._remaining(deadline))
                try:
                    connected_socket = context.wrap_socket(
                        raw_socket,
                        server_hostname=target.hostname,
                    )
                except (OSError, ssl.SSLError, TimeoutError) as exc:
                    raise PublicTransportError(
                        "Recipe URL TLS handshake failed."
                    ) from exc
                connected_socket.settimeout(self._remaining(deadline))

            request = _render_request(target, headers)
            try:
                connected_socket.sendall(request)
            except (OSError, TimeoutError) as exc:
                raise PublicTransportError("Recipe URL request failed.") from exc
            self._remaining(deadline)
            reader = _SocketReader(
                connected_socket,
                deadline=deadline,
                monotonic=self._monotonic,
            )
            status_code, response_headers = _read_response_head(reader)
            if 300 <= status_code < 400:
                raise PublicRedirectError("Recipe URL redirects are not allowed.")
            if not 200 <= status_code < 300:
                raise PublicHttpResponseError("Recipe URL returned an error status.")
            body = _read_response_body(
                reader,
                response_headers,
                max_bytes=max_bytes,
            )
            return PublicHttpResponse(
                status_code=status_code,
                body=body,
                charset=_response_charset(response_headers),
            )
        finally:
            if connected_socket is not None:
                connected_socket.close()
            elif raw_socket is not None:
                raw_socket.close()

    def _resolve_and_validate(
        self,
        target: _RequestTarget,
        deadline: float,
    ) -> list[str]:
        if target.literal_address is not None:
            raw_addresses: Sequence[str] = [target.literal_address]
        else:
            try:
                raw_addresses = self._resolver(
                    target.hostname,
                    target.port,
                    self._remaining(deadline),
                )
            except PublicTransportError:
                raise
            except Exception as exc:  # noqa: BLE001 - isolate resolver failures.
                raise PublicTransportError("DNS resolution failed.") from exc
            self._remaining(deadline)

        if isinstance(raw_addresses, (str, bytes)) or not raw_addresses:
            raise PublicTransportError("DNS resolution returned no usable address.")
        if len(raw_addresses) > MAX_RESOLVED_ADDRESSES:
            raise PublicDnsResolutionLimitError(
                "DNS resolution returned too many addresses."
            )

        addresses: list[str] = []
        for raw_address in raw_addresses:
            if not isinstance(raw_address, str):
                raise PublicTransportError("DNS resolution returned invalid data.")
            address = _require_public_address(raw_address)
            if address not in addresses:
                addresses.append(address)
        if not addresses:
            raise PublicTransportError("DNS resolution returned no usable address.")
        return addresses
