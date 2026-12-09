from __future__ import annotations

import io
import json
import os
from pathlib import Path

import pytest

from ops.sqlite import check_staging_runtime as probe


class _ShortReadingStream(io.BytesIO):
    def read(self, size: int = -1) -> bytes:
        if size < 0:
            size = 17
        return super().read(min(size, 17))


def _maps_line(path: Path, *, executable: bool = True, inode: int | None = None) -> str:
    info = path.stat()
    device = f"{os.major(info.st_dev):x}:{os.minor(info.st_dev):x}"
    permissions = "r-xp" if executable else "r--p"
    return f"70000000-70001000 {permissions} 00000000 {device} {inode or info.st_ino} {path}\n"


def _fixture(monkeypatch, tmp_path: Path, digest: str = probe.REVIEWED_SHA256):
    library = tmp_path / "libsqlite3.so.0"
    library.write_bytes(b"offline sqlite fixture")
    monkeypatch.setattr(probe, "_runtime_supported", lambda: True)
    monkeypatch.setattr(probe, "_source_id", lambda: probe.REVIEWED_SOURCE_ID)
    monkeypatch.setattr(probe, "_sha256_fd", lambda _fd, _size: digest)
    return library


def test_reviewed_live_library_passes(monkeypatch, tmp_path: Path, capsys) -> None:
    library = _fixture(monkeypatch, tmp_path)
    maps_text = _maps_line(library)

    assert probe.check_runtime(maps_text) == {
        "status": "PASS",
        "scope": "staging_isolated_process_only",
    }
    monkeypatch.setattr(probe, "_read_maps", lambda: maps_text)
    assert probe.main([]) == 0
    assert json.loads(capsys.readouterr().out) == {
        "status": "PASS",
        "scope": "staging_isolated_process_only",
    }


def test_reviewed_alpine_runtime_pair_passes(monkeypatch, tmp_path: Path) -> None:
    library = _fixture(monkeypatch, tmp_path, probe.ALPINE_SHA256)
    monkeypatch.setattr(probe, "_source_id", lambda: probe.ALPINE_SOURCE_ID)

    assert probe.check_runtime(_maps_line(library)) == {
        "status": "PASS",
        "scope": "staging_isolated_process_only",
    }


@pytest.mark.parametrize(
    ("digest", "source_id"),
    [
        (probe.REVIEWED_SHA256, probe.ALPINE_SOURCE_ID),
        (probe.ALPINE_SHA256, probe.REVIEWED_SOURCE_ID),
    ],
)
def test_reviewed_runtime_pairs_cannot_be_crossed(
    monkeypatch, tmp_path: Path, digest: str, source_id: str
) -> None:
    library = _fixture(monkeypatch, tmp_path, digest)
    monkeypatch.setattr(probe, "_source_id", lambda: source_id)

    assert probe.check_runtime(_maps_line(library)) == {
        "status": "HOLD",
        "reason": "source_id_mismatch",
    }


def test_unknown_and_known_bad_digests_hold(monkeypatch, tmp_path: Path) -> None:
    library = _fixture(monkeypatch, tmp_path, "0" * 64)
    assert probe.check_runtime(_maps_line(library))["reason"] == "unknown_digest"

    monkeypatch.setattr(probe, "_sha256_fd", lambda _fd, _size: probe.NOBLE_SHA256)
    assert probe.check_runtime(_maps_line(library))["reason"] == "known_bad_digest"


def test_known_bad_digest_is_classified_before_source_id(monkeypatch, tmp_path: Path) -> None:
    library = _fixture(monkeypatch, tmp_path, probe.NOBLE_SHA256)
    monkeypatch.setattr(probe, "_source_id", lambda: "unreviewed")

    assert probe.check_runtime(_maps_line(library))["reason"] == "known_bad_digest"


def test_source_id_and_reviewed_digest_are_both_required(monkeypatch, tmp_path: Path) -> None:
    library = _fixture(monkeypatch, tmp_path)
    monkeypatch.setattr(probe, "_source_id", lambda: "unreviewed")

    assert probe.check_runtime(_maps_line(library))["reason"] == "source_id_mismatch"

    monkeypatch.setattr(probe, "_source_id", lambda: probe.REVIEWED_SOURCE_ID)
    monkeypatch.setattr(probe, "_sha256_fd", lambda _fd, _size: "0" * 64)
    assert probe.check_runtime(_maps_line(library))["reason"] == "unknown_digest"


def test_maps_reader_continues_after_short_reads(monkeypatch, tmp_path: Path) -> None:
    library = tmp_path / "libsqlite3.so.0"
    library.write_bytes(b"fixture")
    later_mapping = _maps_line(library)
    maps_bytes = ("1000-2000 r--p 00000000 00:00 0 /unrelated\n" + later_mapping).encode()
    monkeypatch.setattr("builtins.open", lambda *_args, **_kwargs: _ShortReadingStream(maps_bytes))

    maps_text = probe._read_maps()
    assert maps_text.endswith(later_mapping)
    assert probe._library_mapping(maps_text)[0] == str(library)


def test_maps_reader_rejects_input_over_limit(monkeypatch) -> None:
    maps_bytes = b"x" * (probe.MAX_MAPS_BYTES + 1)
    monkeypatch.setattr("builtins.open", lambda *_args, **_kwargs: _ShortReadingStream(maps_bytes))

    with pytest.raises(probe.Hold) as exc_info:
        probe._read_maps()

    assert exc_info.value.reason == "maps_invalid"


def test_mapped_library_open_is_nonblocking_and_nofollow(
    monkeypatch, tmp_path: Path
) -> None:
    library = tmp_path / "libsqlite3.so.0"
    library.write_bytes(b"fixture")
    info = library.stat()
    original_open = os.open
    seen_flags: list[int] = []

    def recording_open(path: str, flags: int) -> int:
        seen_flags.append(flags)
        return original_open(path, flags)

    monkeypatch.setattr(probe.os, "open", recording_open)
    probe._mapped_library_digest(str(library), info.st_dev, info.st_ino)

    assert seen_flags
    assert seen_flags[0] & os.O_NONBLOCK
    if hasattr(os, "O_NOFOLLOW"):
        assert seen_flags[0] & os.O_NOFOLLOW


def test_deleted_mismatched_and_multiple_mappings_hold(monkeypatch, tmp_path: Path) -> None:
    first = _fixture(monkeypatch, tmp_path)
    second_dir = tmp_path / "other"
    second_dir.mkdir()
    second = second_dir / "libsqlite3.so.0"
    second.write_bytes(b"second fixture")

    assert probe.check_runtime(_maps_line(first).rstrip() + " (deleted)\n")["reason"] == "mapping_deleted"
    assert probe.check_runtime(_maps_line(first, inode=first.stat().st_ino + 1))["reason"] == "mapping_mismatch"
    assert probe.check_runtime(_maps_line(first) + _maps_line(second))["reason"] == "mapping_multiple"


def test_non_executable_mapping_and_arguments_hold_without_leaking_input(
    monkeypatch, tmp_path: Path, capsys
) -> None:
    library = _fixture(monkeypatch, tmp_path)
    assert probe.check_runtime(_maps_line(library, executable=False))["reason"] == "mapping_non_executable"

    private_input = "private-value"
    assert probe.main([private_input]) == 1
    output = capsys.readouterr().out
    assert private_input not in output
    assert json.loads(output) == {"status": "HOLD", "reason": "invalid_arguments"}
