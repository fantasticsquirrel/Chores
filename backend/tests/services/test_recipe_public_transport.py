from __future__ import annotations

import ssl
from collections.abc import Callable

import pytest

from app.services.recipes.public_transport import (
    MAX_RESOLVED_ADDRESSES,
    PublicDnsResolutionLimitError,
    PublicHttpResponseError,
    PublicOnlyHttpTransport,
    PublicRedirectError,
    PublicResponseTooLargeError,
    PublicTransportCapacityError,
    PublicTransportTimeoutError,
    PublicUrlPolicyError,
    _SocketReader,
    resolve_addresses_bounded,
)


def _http_response(
    body: bytes,
    *,
    status: str = "200 OK",
    headers: tuple[tuple[str, str], ...] = (),
) -> bytes:
    rendered_headers = b"".join(
        f"{name}: {value}\r\n".encode("ascii") for name, value in headers
    )
    return (
        f"HTTP/1.1 {status}\r\n".encode("ascii")
        + rendered_headers
        + b"\r\n"
        + body
    )


class ScriptedSocket:
    def __init__(
        self,
        response: bytes,
        *,
        on_recv: Callable[[], None] | None = None,
        max_recv_size: int | None = None,
    ) -> None:
        self.response = bytearray(response)
        self.on_recv = on_recv
        self.max_recv_size = max_recv_size
        self.sent = bytearray()
        self.timeouts: list[float] = []
        self.closed = False

    def settimeout(self, value: float) -> None:
        self.timeouts.append(value)

    def sendall(self, value: bytes) -> None:
        self.sent.extend(value)

    def recv(self, size: int) -> bytes:
        if self.on_recv is not None:
            self.on_recv()
        if not self.response:
            return b""
        if self.max_recv_size is not None:
            size = min(size, self.max_recv_size)
        value = bytes(self.response[:size])
        del self.response[:size]
        return value

    def close(self) -> None:
        self.closed = True


class ConnectionRecorder:
    def __init__(self, scripted_socket: ScriptedSocket) -> None:
        self.scripted_socket = scripted_socket
        self.calls: list[tuple[tuple[str, int], float]] = []

    def __call__(self, address: tuple[str, int], timeout: float) -> ScriptedSocket:
        self.calls.append((address, timeout))
        return self.scripted_socket


class FakeTlsContext:
    check_hostname = True
    verify_mode = ssl.CERT_REQUIRED

    def __init__(self) -> None:
        self.calls: list[tuple[ScriptedSocket, str]] = []

    def wrap_socket(
        self,
        raw_socket: ScriptedSocket,
        *,
        server_hostname: str,
    ) -> ScriptedSocket:
        self.calls.append((raw_socket, server_hostname))
        return raw_socket


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class RejectingLimiter:
    def __init__(self) -> None:
        self.acquire_calls: list[bool] = []
        self.release_calls = 0

    def acquire(self, *, blocking: bool) -> bool:
        self.acquire_calls.append(blocking)
        return False

    def release(self) -> None:
        self.release_calls += 1


@pytest.mark.parametrize(
    "url",
    [
        "ftp://recipes.example.test/soup",
        "http://localhost/soup",
        "http://127.0.0.1/soup",
        "http://10.0.0.5/soup",
        "http://169.254.169.254/latest/meta-data",
        "http://[::1]/soup",
        "https://user:password@recipes.example.test/soup",
    ],
)
def test_public_transport_rejects_unsafe_url_policy_before_dns(url: str) -> None:
    def fail_resolver(host: str, port: int, timeout: float) -> list[str]:
        raise AssertionError("unsafe URLs must not reach DNS")

    transport = PublicOnlyHttpTransport(resolver=fail_resolver)

    with pytest.raises(PublicUrlPolicyError):
        transport.fetch(url, timeout_seconds=10, max_bytes=1024)


def test_public_transport_fails_closed_when_any_dns_answer_is_not_public() -> None:
    def resolver(host: str, port: int, timeout: float) -> list[str]:
        return ["93.184.216.34", "192.168.10.8"]

    def fail_connect(address: tuple[str, int], timeout: float) -> ScriptedSocket:
        raise AssertionError("mixed public/private answers must not connect")

    transport = PublicOnlyHttpTransport(
        resolver=resolver,
        connection_factory=fail_connect,
    )

    with pytest.raises(PublicUrlPolicyError):
        transport.fetch(
            "https://recipes.example.test/soup",
            timeout_seconds=10,
            max_bytes=1024,
        )


@pytest.mark.parametrize(
    "address",
    [
        "0.0.0.1",
        "100.64.0.1",
        "224.0.0.1",
        "240.0.0.1",
        "::ffff:8.8.8.8",
        "64:ff9b::808:808",
        "2001::1",
        "2002:808:808::1",
        "3fff::1",
        "5f00::1",
        "fe80::1%eth0",
        "ff0e::1",
    ],
)
def test_public_transport_rejects_non_public_unicast_address_classes(
    address: str,
) -> None:
    def fail_connect(target: tuple[str, int], timeout: float) -> ScriptedSocket:
        raise AssertionError("non-public unicast addresses must not connect")

    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: [address],
        connection_factory=fail_connect,
    )

    with pytest.raises(PublicUrlPolicyError):
        transport.fetch(
            "https://recipes.example.test/soup",
            timeout_seconds=10,
            max_bytes=1024,
        )


def test_public_transport_accepts_public_ipv6_and_pins_numeric_connection() -> None:
    scripted_socket = ScriptedSocket(
        _http_response(b"ok", headers=(("Content-Length", "2"),))
    )
    connection = ConnectionRecorder(scripted_socket)
    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: ["2606:4700:4700::1111"],
        connection_factory=connection,
    )

    response = transport.fetch(
        "http://recipes.example.test/soup",
        timeout_seconds=10,
        max_bytes=1024,
    )

    assert response.body == b"ok"
    assert connection.calls[0][0] == ("2606:4700:4700::1111", 80)


def test_public_transport_reports_address_limit_instead_of_truncating() -> None:
    addresses = [f"192.0.2.{index}" for index in range(MAX_RESOLVED_ADDRESSES + 1)]

    def fail_connect(target: tuple[str, int], timeout: float) -> ScriptedSocket:
        raise AssertionError("an over-limit answer set must not connect")

    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: addresses,
        connection_factory=fail_connect,
    )

    with pytest.raises(PublicDnsResolutionLimitError):
        transport.fetch(
            "https://recipes.example.test/soup",
            timeout_seconds=10,
            max_bytes=1024,
        )


def test_bounded_resolver_reports_synthetic_over_limit_output(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FakeProcess:
        returncode = 0

        def communicate(self, timeout: float | None = None) -> tuple[str, None]:
            addresses = [
                f"192.0.2.{index}" for index in range(MAX_RESOLVED_ADDRESSES + 1)
            ]
            return (f'["' + '\",\"'.join(addresses) + '"]', None)

        def kill(self) -> None:
            raise AssertionError("synthetic resolver completes before its deadline")

    monkeypatch.setattr(
        "app.services.recipes.public_transport.subprocess.Popen",
        lambda *args, **kwargs: FakeProcess(),
    )

    with pytest.raises(PublicDnsResolutionLimitError):
        resolve_addresses_bounded("recipes.example.test", 443, 1)


def test_public_transport_pins_numeric_connection_ignores_proxy_env_and_returns_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:8080")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:8080")
    monkeypatch.setenv("ALL_PROXY", "socks5://127.0.0.1:1080")
    scripted_socket = ScriptedSocket(
        _http_response(
            b"<html>recipe</html>",
            headers=(
                ("Content-Length", "19"),
                ("Content-Type", "text/html; charset=utf-8"),
            ),
        )
    )
    connection = ConnectionRecorder(scripted_socket)
    resolver_calls: list[tuple[str, int, float]] = []

    def resolver(host: str, port: int, timeout: float) -> list[str]:
        resolver_calls.append((host, port, timeout))
        return ["93.184.216.34"]

    transport = PublicOnlyHttpTransport(
        resolver=resolver,
        connection_factory=connection,
    )

    response = transport.fetch(
        "http://recipes.example.test/soup?meal=dinner",
        timeout_seconds=10,
        max_bytes=1024,
        headers={"User-Agent": "RecipeImporter/Test"},
    )

    assert response.body == b"<html>recipe</html>"
    assert response.charset == "utf-8"
    assert resolver_calls[0][:2] == ("recipes.example.test", 80)
    assert connection.calls[0][0] == ("93.184.216.34", 80)
    assert b"GET /soup?meal=dinner HTTP/1.1\r\n" in scripted_socket.sent
    assert b"Host: recipes.example.test\r\n" in scripted_socket.sent
    assert b"127.0.0.1:8080" not in scripted_socket.sent
    assert scripted_socket.closed is True


def test_public_transport_uses_original_tls_hostname_with_verified_context() -> None:
    scripted_socket = ScriptedSocket(
        _http_response(b"ok", headers=(("Content-Length", "2"),))
    )
    connection = ConnectionRecorder(scripted_socket)
    tls_context = FakeTlsContext()
    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: ["93.184.216.34"],
        connection_factory=connection,
        tls_context_factory=lambda: tls_context,
    )

    response = transport.fetch(
        "https://recipes.example.test:8443/soup",
        timeout_seconds=10,
        max_bytes=1024,
    )

    assert response.body == b"ok"
    assert connection.calls[0][0] == ("93.184.216.34", 8443)
    assert tls_context.calls == [(scripted_socket, "recipes.example.test")]
    assert b"Host: recipes.example.test:8443\r\n" in scripted_socket.sent


def test_public_transport_rejects_redirect_without_following() -> None:
    scripted_socket = ScriptedSocket(
        _http_response(
            b"",
            status="302 Found",
            headers=(("Location", "https://other.example.test/recipe"),),
        )
    )
    connection = ConnectionRecorder(scripted_socket)
    resolver_calls = 0

    def resolver(host: str, port: int, timeout: float) -> list[str]:
        nonlocal resolver_calls
        resolver_calls += 1
        return ["93.184.216.34"]

    transport = PublicOnlyHttpTransport(
        resolver=resolver,
        connection_factory=connection,
    )

    with pytest.raises(PublicRedirectError):
        transport.fetch(
            "http://recipes.example.test/redirect",
            timeout_seconds=10,
            max_bytes=1024,
        )

    assert resolver_calls == 1
    assert len(connection.calls) == 1


@pytest.mark.parametrize(
    "response",
    [
        _http_response(b"123456", headers=(("Content-Length", "6"),)),
        _http_response(b"123456"),
        _http_response(
            b"6\r\n123456\r\n0\r\n\r\n",
            headers=(("Transfer-Encoding", "chunked"),),
        ),
    ],
)
def test_public_transport_enforces_strict_response_byte_ceiling(response: bytes) -> None:
    scripted_socket = ScriptedSocket(response)
    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: ["93.184.216.34"],
        connection_factory=ConnectionRecorder(scripted_socket),
    )

    with pytest.raises(PublicResponseTooLargeError):
        transport.fetch(
            "http://recipes.example.test/large",
            timeout_seconds=10,
            max_bytes=5,
        )


@pytest.mark.parametrize(
    "content_length",
    [
        "+2",
        "2x",
        "000000000000000000000",
    ],
)
def test_public_transport_rejects_invalid_or_unbounded_content_length(
    content_length: str,
) -> None:
    scripted_socket = ScriptedSocket(
        _http_response(b"ok", headers=(("Content-Length", content_length),))
    )
    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: ["93.184.216.34"],
        connection_factory=ConnectionRecorder(scripted_socket),
    )

    with pytest.raises(PublicHttpResponseError):
        transport.fetch(
            "http://recipes.example.test/length",
            timeout_seconds=10,
            max_bytes=1024,
        )


def test_public_transport_classifies_bounded_numeric_length_over_ceiling() -> None:
    scripted_socket = ScriptedSocket(
        _http_response(
            b"",
            headers=(("Content-Length", "99999999999999999999"),),
        )
    )
    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: ["93.184.216.34"],
        connection_factory=ConnectionRecorder(scripted_socket),
    )

    with pytest.raises(PublicResponseTooLargeError):
        transport.fetch(
            "http://recipes.example.test/length",
            timeout_seconds=10,
            max_bytes=1024,
        )


def test_socket_reader_rejects_delimiter_already_buffered_past_limit() -> None:
    reader = _SocketReader(
        ScriptedSocket(b""),
        deadline=10,
        monotonic=FakeClock(),
    )
    reader.buffer.extend(b"12345678\r\n")

    with pytest.raises(PublicHttpResponseError):
        reader.read_until(b"\r\n", limit=8)


@pytest.mark.parametrize(
    ("declared_charset", "expected_charset"),
    [
        ("UTF_8", "utf-8"),
        ("windows-1252", "windows-1252"),
        ("x-unexpected-codec", "utf-8"),
    ],
)
def test_public_transport_normalizes_only_known_safe_charsets(
    declared_charset: str,
    expected_charset: str,
) -> None:
    scripted_socket = ScriptedSocket(
        _http_response(
            b"ok",
            headers=(
                ("Content-Length", "2"),
                ("Content-Type", f"text/html; charset={declared_charset}"),
            ),
        )
    )
    transport = PublicOnlyHttpTransport(
        resolver=lambda host, port, timeout: ["93.184.216.34"],
        connection_factory=ConnectionRecorder(scripted_socket),
    )

    response = transport.fetch(
        "http://recipes.example.test/charset",
        timeout_seconds=10,
        max_bytes=1024,
    )

    assert response.charset == expected_charset


def test_public_transport_total_deadline_includes_dns_and_response_headers() -> None:
    clock = FakeClock()

    def resolver(host: str, port: int, timeout: float) -> list[str]:
        clock.advance(9)
        return ["93.184.216.34"]

    scripted_socket = ScriptedSocket(
        _http_response(b"ok", headers=(("Content-Length", "2"),)),
        on_recv=lambda: clock.advance(2),
    )
    transport = PublicOnlyHttpTransport(
        resolver=resolver,
        connection_factory=ConnectionRecorder(scripted_socket),
        monotonic=clock,
    )

    with pytest.raises(PublicTransportTimeoutError):
        transport.fetch(
            "http://recipes.example.test/slow",
            timeout_seconds=10,
            max_bytes=1024,
        )


def test_public_transport_total_deadline_includes_response_body() -> None:
    clock = FakeClock()
    header = _http_response(b"", headers=(("Content-Length", "2"),))
    recv_calls = 0

    def resolver(host: str, port: int, timeout: float) -> list[str]:
        clock.advance(9)
        return ["93.184.216.34"]

    def advance_slow_body() -> None:
        nonlocal recv_calls
        recv_calls += 1
        if recv_calls == 2:
            clock.advance(2)

    scripted_socket = ScriptedSocket(
        header + b"ok",
        on_recv=advance_slow_body,
        max_recv_size=len(header),
    )
    transport = PublicOnlyHttpTransport(
        resolver=resolver,
        connection_factory=ConnectionRecorder(scripted_socket),
        monotonic=clock,
    )

    with pytest.raises(PublicTransportTimeoutError):
        transport.fetch(
            "http://recipes.example.test/slow-body",
            timeout_seconds=10,
            max_bytes=1024,
        )


def test_public_transport_rejects_when_concurrency_capacity_is_exhausted() -> None:
    limiter = RejectingLimiter()

    def fail_resolver(host: str, port: int, timeout: float) -> list[str]:
        raise AssertionError("capacity rejection must happen before DNS")

    transport = PublicOnlyHttpTransport(
        resolver=fail_resolver,
        concurrency_limiter=limiter,
    )

    with pytest.raises(PublicTransportCapacityError):
        transport.fetch(
            "https://recipes.example.test/soup",
            timeout_seconds=10,
            max_bytes=1024,
        )

    assert limiter.acquire_calls == [False]
    assert limiter.release_calls == 0
