from __future__ import annotations

import json
from pathlib import Path

import pytest

from ops.sqlite import wal_measure


def test_synthetic_measurement_ignores_inherited_production_storage(monkeypatch, tmp_path: Path) -> None:
    inherited_database = tmp_path / "must-not-be-created.sqlite3"
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{inherited_database}")

    result = wal_measure.run_measurement(
        wal_measure.ProbeConfig(duration_seconds=0.8, households=1, history_days=2)
    )

    assert result["passed"] is True
    assert result["schema"]["source"] == "application_sqlalchemy_metadata"
    assert result["schema"]["table_count"] > 20
    assert result["sqlite"]["journal_mode"] == "wal"
    assert result["sqlite"]["integrity_check"] == "ok"
    assert result["sqlite"]["foreign_key_violations"] == 0
    assert result["operations"]["parent_write"]["successes"] >= 3
    assert result["operations"]["child_write"]["successes"] >= 3
    assert result["operations"]["read"]["successes"] >= 3
    assert inherited_database.exists() is False


def test_cli_has_no_database_path_option() -> None:
    with pytest.raises(SystemExit) as exc_info:
        wal_measure.build_parser().parse_args(["--database", "/tmp/not-accepted.sqlite3"])

    assert exc_info.value.code == 2


def test_cli_declares_budget_and_returns_nonzero_for_failed_result(monkeypatch, capsys) -> None:
    monkeypatch.setattr(
        wal_measure,
        "run_measurement",
        lambda _config: {
            "event": "result",
            "passed": False,
            "failures": ["read:p95_budget"],
            "observational_only": True,
        },
    )

    assert wal_measure.main(["--duration-seconds", "0.2", "--households", "1", "--history-days", "1"]) == 1
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [line["event"] for line in lines] == ["budget", "result"]
    assert lines[0]["limits"]["errors"] == 0
    assert lines[1]["failures"] == ["read:p95_budget"]
