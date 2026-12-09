#!/usr/bin/env python3
"""Read-only staging proof for the SQLite library in this Python process."""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import sqlite3
import stat
import sys


REVIEWED_SHA256 = "2c3dd04f2f8b26884b18ca6cbca5831271412f86ba9ec1986520bc18e8ff1b40"
NOBLE_SHA256 = "fa6d79b17cd5245e288746e4de641e1b75bae90e56aa6287866030efb55a59ba"
REVIEWED_SOURCE_ID = (
    "2024-08-13 09:16:08 "
    "c9c2ab54ba1f5f46360f1b4f35d849cd3f080e6fc2b6c60e91b16c63f69aalt1"
)
ALPINE_SHA256 = "2a0a9f55c43f4f1d1f6021a951ca02653690264352e7a0ff4d80fbe85da3ecca"
ALPINE_SOURCE_ID = (
    "2026-10-16 14:45:20 "
    "555e07ef33f69a0957d24d8e555b702464a131d6f1607f4c3c1e4551e8e6ca76"
)
REVIEWED_RUNTIME_PAIRS = frozenset(
    {
        (REVIEWED_SHA256, REVIEWED_SOURCE_ID),
        (ALPINE_SHA256, ALPINE_SOURCE_ID),
    }
)
MAX_MAPS_BYTES = 1 << 20
MAX_LIBRARY_BYTES = 64 << 20
_LIBRARY_NAME = re.compile(r"^libsqlite3\.so(?:\.\d+)*$")


class Hold(Exception):
    def __init__(self, reason: str) -> None:
        self.reason = reason


def _runtime_supported() -> bool:
    return sys.platform.startswith("linux") and platform.machine().lower() in {
        "x86_64",
        "amd64",
    }


def _source_id() -> str:
    connection = sqlite3.connect(":memory:")
    try:
        row = connection.execute("SELECT sqlite_source_id()").fetchone()
    finally:
        connection.close()
    if row is None or len(row) != 1 or not isinstance(row[0], str):
        raise Hold("source_id_error")
    return row[0]


def _read_maps() -> str:
    chunks: list[bytes] = []
    total = 0
    with open("/proc/self/maps", "rb") as maps_file:
        while True:
            chunk = maps_file.read(MAX_MAPS_BYTES + 1 - total)
            if not chunk:
                break
            chunks.append(chunk)
            total += len(chunk)
            if total > MAX_MAPS_BYTES:
                raise Hold("maps_invalid")
    data = b"".join(chunks)
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise Hold("maps_invalid") from exc


def _library_mapping(maps_text: str) -> tuple[str, int, int]:
    candidates: list[tuple[str, str, int, int]] = []
    for line in maps_text.splitlines():
        fields = line.split(maxsplit=5)
        if len(fields) != 6:
            continue
        permissions, device, inode_text, path = fields[1], fields[3], fields[4], fields[5]
        deleted = path.endswith(" (deleted)")
        bare_path = path[:-10] if deleted else path
        if not _LIBRARY_NAME.fullmatch(os.path.basename(bare_path)):
            continue
        if deleted:
            raise Hold("mapping_deleted")
        try:
            major_text, minor_text = device.split(":", 1)
            device_number = os.makedev(int(major_text, 16), int(minor_text, 16))
            inode = int(inode_text, 10)
        except (ValueError, OverflowError) as exc:
            raise Hold("maps_invalid") from exc
        if not bare_path.startswith("/") or inode <= 0:
            raise Hold("maps_invalid")
        candidates.append((bare_path, permissions, device_number, inode))

    if not candidates:
        raise Hold("mapping_missing")
    identities = {(item[2], item[3]) for item in candidates}
    if len(identities) != 1:
        raise Hold("mapping_multiple")
    if not any(len(item[1]) >= 3 and item[1][2] == "x" for item in candidates):
        raise Hold("mapping_non_executable")
    paths = {item[0] for item in candidates}
    if len(paths) != 1:
        raise Hold("mapping_multiple")
    path = candidates[0][0]
    device_number, inode = next(iter(identities))
    return path, device_number, inode


def _sha256_fd(fd: int, size: int) -> str:
    digest = hashlib.sha256()
    remaining = size
    while remaining:
        chunk = os.read(fd, min(1024 * 1024, remaining))
        if not chunk:
            raise Hold("file_invalid")
        digest.update(chunk)
        remaining -= len(chunk)
    if os.read(fd, 1):
        raise Hold("file_invalid")
    return digest.hexdigest()


def _mapped_library_digest(path: str, expected_device: int, expected_inode: int) -> str:
    flags = (
        os.O_RDONLY
        | getattr(os, "O_CLOEXEC", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    fd = os.open(path, flags)
    try:
        before = os.fstat(fd)
        if (
            not stat.S_ISREG(before.st_mode)
            or before.st_dev != expected_device
            or before.st_ino != expected_inode
        ):
            raise Hold("mapping_mismatch")
        if before.st_size <= 0 or before.st_size > MAX_LIBRARY_BYTES:
            raise Hold("file_invalid")
        digest = _sha256_fd(fd, before.st_size)
        after = os.fstat(fd)
        if (after.st_dev, after.st_ino, after.st_size) != (
            before.st_dev,
            before.st_ino,
            before.st_size,
        ):
            raise Hold("file_invalid")
        return digest
    finally:
        os.close(fd)


def check_runtime(maps_text: str | None = None) -> dict[str, str]:
    try:
        if not _runtime_supported():
            raise Hold("unsupported_runtime")
        path, device_number, inode = _library_mapping(
            _read_maps() if maps_text is None else maps_text
        )
        digest = _mapped_library_digest(path, device_number, inode)
        if digest == NOBLE_SHA256:
            raise Hold("known_bad_digest")
        source_id = _source_id()
        if source_id not in {pair[1] for pair in REVIEWED_RUNTIME_PAIRS}:
            raise Hold("source_id_mismatch")
        if digest not in {pair[0] for pair in REVIEWED_RUNTIME_PAIRS}:
            raise Hold("unknown_digest")
        if (digest, source_id) not in REVIEWED_RUNTIME_PAIRS:
            raise Hold("source_id_mismatch")
        return {"status": "PASS", "scope": "staging_isolated_process_only"}
    except Hold as exc:
        return {"status": "HOLD", "reason": exc.reason}
    except Exception:
        return {"status": "HOLD", "reason": "check_error"}


def main(argv: list[str] | None = None) -> int:
    if (sys.argv[1:] if argv is None else argv):
        result = {"status": "HOLD", "reason": "invalid_arguments"}
    else:
        result = check_runtime()
    print(json.dumps(result, separators=(",", ":"), sort_keys=True))
    return 0 if result["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
