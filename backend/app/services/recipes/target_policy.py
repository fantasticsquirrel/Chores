from __future__ import annotations

import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
import urllib.parse
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.services.recipes.transport_errors import (
    PublicDnsResolutionLimitError,
    PublicTransportError,
    PublicTransportTimeoutError,
    PublicUrlPolicyError,
)

MAX_RESOLVED_ADDRESSES = 16
MAX_URL_LENGTH = 4_096
HOST_LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
HEADER_NAME = re.compile(rb"^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")
PUBLIC_IPV6_UNICAST = ipaddress.ip_network("2000::/3")
BLOCKED_IPV4_NETWORKS = tuple(
    ipaddress.ip_network(network)
    for network in (
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.0.0.0/24",
        "192.0.2.0/24",
        "192.88.99.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
    )
)
BLOCKED_IPV6_NETWORKS = tuple(
    ipaddress.ip_network(network)
    for network in (
        # IETF protocol assignments, including Teredo and ORCHID.
        "2001::/23",
        # Documentation, 6to4 transition, and other non-host special use.
        "2001:db8::/32",
        "2002::/16",
        "3fff::/20",
        "5f00::/16",
    )
)


@dataclass(frozen=True)
class RequestTarget:
    scheme: str
    hostname: str
    port: int
    request_path: str
    host_header: str
    literal_address: str | None


RESOLVER_SCRIPT = """
import json
import socket
import sys

host = sys.argv[1]
port = int(sys.argv[2])
limit = int(sys.argv[3])
addresses = []
for result in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
    address = result[4][0]
    if address not in addresses:
        addresses.append(address)
    if len(addresses) > limit:
        break
print(json.dumps(addresses, separators=(",", ":")))
""".strip()


def resolve_addresses_bounded(hostname: str, port: int, timeout: float) -> list[str]:
    """Resolve in a killable subprocess so DNS is part of the wall-clock budget."""
    if timeout <= 0:
        raise PublicTransportTimeoutError("DNS resolution timed out.")
    try:
        process = subprocess.Popen(  # noqa: S603 - fixed interpreter and script.
            [
                sys.executable,
                "-I",
                "-c",
                RESOLVER_SCRIPT,
                hostname,
                str(port),
                str(MAX_RESOLVED_ADDRESSES),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            env={"PATH": os.defpath, "LANG": "C", "LC_ALL": "C"},
            close_fds=True,
        )
    except OSError as exc:
        raise PublicTransportError("DNS resolver could not start.") from exc

    try:
        output, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        process.kill()
        process.communicate()
        raise PublicTransportTimeoutError("DNS resolution timed out.") from exc

    if process.returncode != 0 or len(output) > 4_096:
        raise PublicTransportError("DNS resolution failed.")
    try:
        addresses = json.loads(output)
    except (json.JSONDecodeError, TypeError) as exc:
        raise PublicTransportError("DNS resolution returned invalid data.") from exc
    if not isinstance(addresses, list) or not all(
        isinstance(address, str) for address in addresses
    ):
        raise PublicTransportError("DNS resolution returned invalid data.")
    if len(addresses) > MAX_RESOLVED_ADDRESSES:
        raise PublicDnsResolutionLimitError(
            "DNS resolution returned too many addresses."
        )
    return addresses


def connect_numeric(address: tuple[str, int], timeout: float) -> socket.socket:
    """Connect directly to a numeric address without a second name lookup."""
    ip = ipaddress.ip_address(address[0])
    family = socket.AF_INET6 if ip.version == 6 else socket.AF_INET
    connected = socket.socket(family, socket.SOCK_STREAM)
    try:
        connected.settimeout(timeout)
        destination: tuple[Any, ...]
        if ip.version == 6:
            destination = (str(ip), address[1], 0, 0)
        else:
            destination = (str(ip), address[1])
        connected.connect(destination)
    except BaseException:
        connected.close()
        raise
    return connected


def parse_request_target(url: str) -> RequestTarget:
    if not isinstance(url, str) or not url or len(url) > MAX_URL_LENGTH:
        raise PublicUrlPolicyError("Recipe URL is not allowed.")
    if any(ord(character) < 32 or ord(character) == 127 for character in url):
        raise PublicUrlPolicyError("Recipe URL is not allowed.")
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
        raw_hostname = parsed.hostname
    except ValueError as exc:
        raise PublicUrlPolicyError("Recipe URL is not allowed.") from exc
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"} or not raw_hostname or not parsed.netloc:
        raise PublicUrlPolicyError("Recipe URL is not allowed.")
    if parsed.username is not None or parsed.password is not None:
        raise PublicUrlPolicyError("Recipe URL is not allowed.")

    hostname, literal_address = normalize_hostname(raw_hostname)
    actual_port = port if port is not None else (443 if scheme == "https" else 80)
    if not 1 <= actual_port <= 65_535:
        raise PublicUrlPolicyError("Recipe URL is not allowed.")

    try:
        path = urllib.parse.quote(
            parsed.path or "/",
            safe="/%!$&'()*+,-.:;=@_~",
        )
        query = urllib.parse.quote(
            parsed.query,
            safe="/%!$&'()*+,-.:;=?@_~",
        )
    except UnicodeError as exc:
        raise PublicUrlPolicyError("Recipe URL is not allowed.") from exc
    request_path = f"{path}?{query}" if query else path
    default_port = 443 if scheme == "https" else 80
    rendered_host = f"[{hostname}]" if ":" in hostname else hostname
    host_header = (
        rendered_host
        if actual_port == default_port
        else f"{rendered_host}:{actual_port}"
    )
    return RequestTarget(
        scheme=scheme,
        hostname=hostname,
        port=actual_port,
        request_path=request_path,
        host_header=host_header,
        literal_address=literal_address,
    )


def normalize_hostname(raw_hostname: str) -> tuple[str, str | None]:
    hostname = raw_hostname.rstrip(".").lower()
    if not hostname or "%" in hostname:
        raise PublicUrlPolicyError("Recipe URL is not allowed.")
    try:
        address = ipaddress.ip_address(hostname)
    except ValueError:
        try:
            hostname = hostname.encode("idna").decode("ascii")
        except UnicodeError as exc:
            raise PublicUrlPolicyError("Recipe URL is not allowed.") from exc
        if len(hostname) > 253 or hostname == "localhost" or hostname.endswith(
            ".localhost"
        ):
            raise PublicUrlPolicyError("Recipe URL is not allowed.")
        if any(not HOST_LABEL.fullmatch(label) for label in hostname.split(".")):
            raise PublicUrlPolicyError("Recipe URL is not allowed.")
        return hostname, None
    return str(address), require_public_address(str(address))


def require_public_address(raw_address: str) -> str:
    if "%" in raw_address:
        raise PublicUrlPolicyError("Recipe URL address is not allowed.")
    try:
        address = ipaddress.ip_address(raw_address)
    except ValueError as exc:
        raise PublicUrlPolicyError("Recipe URL address is not allowed.") from exc

    if isinstance(address, ipaddress.IPv4Address):
        blocked = any(address in network for network in BLOCKED_IPV4_NETWORKS)
    else:
        blocked = address not in PUBLIC_IPV6_UNICAST or any(
            address in network for network in BLOCKED_IPV6_NETWORKS
        )
    if blocked:
        raise PublicUrlPolicyError("Recipe URL address is not allowed.")
    return str(address)


def render_request(target: RequestTarget, headers: Mapping[str, str]) -> bytes:
    rendered = [
        f"GET {target.request_path} HTTP/1.1",
        f"Host: {target.host_header}",
        "Accept: text/html, application/xhtml+xml;q=0.9",
        "Accept-Encoding: identity",
        "Connection: close",
    ]
    protected = {
        "host",
        "accept-encoding",
        "connection",
        "content-length",
        "transfer-encoding",
    }
    for name, value in headers.items():
        if not isinstance(name, str) or not isinstance(value, str):
            raise PublicUrlPolicyError("Recipe URL request header is not allowed.")
        try:
            encoded_name = name.encode("ascii", errors="strict")
        except UnicodeError as exc:
            raise PublicUrlPolicyError(
                "Recipe URL request header is not allowed."
            ) from exc
        if (
            name.lower() in protected
            or not HEADER_NAME.fullmatch(encoded_name)
            or "\r" in value
            or "\n" in value
        ):
            raise PublicUrlPolicyError("Recipe URL request header is not allowed.")
        rendered.append(f"{name}: {value}")
    try:
        return ("\r\n".join(rendered) + "\r\n\r\n").encode("latin-1")
    except UnicodeError as exc:
        raise PublicUrlPolicyError(
            "Recipe URL request header is not allowed."
        ) from exc
