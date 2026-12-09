#!/usr/bin/env python3
"""Bounded, synthetic SQLite WAL concurrency observation for Family Manager.

This program has no database-path option.  Every invocation creates and later
removes its own temporary directory, initializes the real application metadata
there, and uses only fictional household data.  Inherited application storage
configuration is overridden before any application module is imported.
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
import json
import math
import os
from pathlib import Path
import signal
import sqlite3
import sys
import tempfile
import threading
import time
from typing import Iterator, Sequence


DEFAULT_DURATION_SECONDS = 1.0
MIN_DURATION_SECONDS = 0.2
MAX_DURATION_SECONDS = 5.0
DEFAULT_HOUSEHOLDS = 3
MAX_HOUSEHOLDS = 8
DEFAULT_HISTORY_DAYS = 14
MAX_HISTORY_DAYS = 60
CHILDREN_PER_HOUSEHOLD = 2
BUSY_TIMEOUT_MS = 500
MIN_SUCCESSFUL_OPERATIONS = 3
TOTAL_WALL_TIMEOUT_SECONDS = 45

# These are deliberately generous observation guards, not a production SLO or
# a capacity approval.  A release owner must set deployment budgets separately.
READ_P95_BUDGET_MS = 100.0
WRITE_P95_BUDGET_MS = 750.0


class SafeArgumentParser(argparse.ArgumentParser):
    """Reject unsafe/unknown arguments without echoing their values."""

    def error(self, _message: str) -> None:
        self.print_usage(sys.stderr)
        self.exit(2, f"{self.prog}: error: invalid arguments\n")


@dataclass(frozen=True)
class ProbeConfig:
    duration_seconds: float = DEFAULT_DURATION_SECONDS
    households: int = DEFAULT_HOUSEHOLDS
    history_days: int = DEFAULT_HISTORY_DAYS

    def validate(self) -> None:
        if not MIN_DURATION_SECONDS <= self.duration_seconds <= MAX_DURATION_SECONDS:
            raise ValueError(
                f"duration_seconds must be between {MIN_DURATION_SECONDS} and {MAX_DURATION_SECONDS}"
            )
        if not 1 <= self.households <= MAX_HOUSEHOLDS:
            raise ValueError(f"households must be between 1 and {MAX_HOUSEHOLDS}")
        if not 1 <= self.history_days <= MAX_HISTORY_DAYS:
            raise ValueError(f"history_days must be between 1 and {MAX_HISTORY_DAYS}")


@dataclass(frozen=True)
class FixtureTarget:
    household_id: int
    parent_user_id: int
    child_id: int
    chore_id: int


@dataclass
class OperationMetrics:
    latencies_ms: list[float] = field(default_factory=list)
    successes: int = 0
    errors: int = 0
    locked: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def record(self, elapsed_ms: float, *, error: bool = False, locked: bool = False) -> None:
        with self._lock:
            self.latencies_ms.append(elapsed_ms)
            if error:
                self.errors += 1
            else:
                self.successes += 1
            if locked:
                self.locked += 1

    def snapshot(self) -> dict[str, int | float | None]:
        with self._lock:
            samples = list(self.latencies_ms)
            successes = self.successes
            errors = self.errors
            locked = self.locked
        return {
            "attempts": len(samples),
            "successes": successes,
            "errors": errors,
            "locked": locked,
            "latency_p95_ms": percentile_95(samples),
        }

    def samples(self) -> list[float]:
        with self._lock:
            return list(self.latencies_ms)


def percentile_95(samples: Sequence[float]) -> float | None:
    """Return the nearest-rank p95, rounded only for stable JSON output."""
    if not samples:
        return None
    ordered = sorted(samples)
    rank = max(0, math.ceil(0.95 * len(ordered)) - 1)
    return round(ordered[rank], 3)


def declared_budget(config: ProbeConfig) -> dict[str, object]:
    """Describe the observation and its fail-closed guards before it runs."""
    config.validate()
    return {
        "event": "budget",
        "observational_only": True,
        "duration_seconds": config.duration_seconds,
        "synthetic_households": config.households,
        "history_days_per_child": config.history_days,
        "children_per_household": CHILDREN_PER_HOUSEHOLD,
        "workers": {"parent_writers": 1, "child_writers": 1, "readers": 1},
        "sqlite_busy_timeout_ms": BUSY_TIMEOUT_MS,
        "total_wall_timeout_seconds": TOTAL_WALL_TIMEOUT_SECONDS,
        "schema_setup_synchronous": "OFF in disposable setup only; workload uses SQLite default",
        "limits": {
            "minimum_successes_per_operation": MIN_SUCCESSFUL_OPERATIONS,
            "read_latency_p95_ms": READ_P95_BUDGET_MS,
            "write_latency_p95_ms": WRITE_P95_BUDGET_MS,
            "errors": 0,
            "locked": 0,
        },
        "interpretation": "synthetic observation; not a production SLO or capacity approval",
    }


def _repository_backend() -> Path:
    backend = Path(__file__).resolve().parents[2] / "backend"
    if not (backend / "app" / "db.py").is_file():
        raise RuntimeError("repository backend could not be located")
    return backend


@contextmanager
def _isolated_application_environment(database_url: str, scratch_root: Path) -> Iterator[None]:
    """Override storage-bearing application settings and restore the caller's env."""
    overrides = {
        "APP_ENV": "test",
        "DATABASE_URL": database_url,
        "FAMILY_TREE_STORAGE_ROOT": str(scratch_root / "family-tree-storage"),
        "SECRET_KEY": "synthetic-wal-probe-key-not-for-any-service",
        "SESSION_COOKIE_SECURE": "false",
    }
    removed = ("PLAYWRIGHT_ISOLATED_DB", "PLAYWRIGHT_SMOKE_RUN_ID")
    prior = {key: os.environ.get(key) for key in (*overrides, *removed)}
    try:
        os.environ.update(overrides)
        for key in removed:
            os.environ.pop(key, None)
        yield
    finally:
        for key, value in prior.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def _initialize_real_schema(database_url: str) -> int:
    backend = _repository_backend()
    if str(backend) not in sys.path:
        sys.path.insert(0, str(backend))

    # Imports happen only after the caller has installed the isolated env.
    from app.config import Settings, get_settings
    from app.db import get_engine, get_session_factory, initialize_database

    get_settings.cache_clear()
    settings = Settings(
        app_env="test",
        database_url=database_url,
        secret_key="synthetic-wal-probe-key-not-for-any-service",
        log_level="CRITICAL",
        session_cookie_secure=False,
    )
    engine = get_engine(database_url)
    try:
        # Schema DDL is disposable setup, not part of the concurrency sample.
        # Avoid dozens of irrelevant fsyncs on a shared host, then restore the
        # normal SQLite default before opening the measured raw connections.
        with engine.connect() as connection:
            connection.exec_driver_sql("PRAGMA synchronous=OFF")
        initialize_database(settings)
        with engine.connect() as connection:
            connection.exec_driver_sql("PRAGMA synchronous=FULL")
            table_count = len(engine.dialect.get_table_names(connection))
    finally:
        engine.dispose()
        get_session_factory.cache_clear()
        get_engine.cache_clear()
        get_settings.cache_clear()
    return table_count


def _connect(database: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(database, timeout=BUSY_TIMEOUT_MS / 1000, isolation_level=None)
    connection.execute("PRAGMA foreign_keys=ON")
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_MS}")
    return connection


def _seed_histories(database: Path, config: ProbeConfig) -> list[FixtureTarget]:
    now = datetime.now(UTC).isoformat()
    first_history_day = date(2026, 1, 1)
    targets: list[FixtureTarget] = []
    connection = _connect(database)
    try:
        connection.execute("BEGIN")
        for household_offset in range(config.households):
            household_id = household_offset + 1
            owner_user_id = household_id * 100
            connection.execute(
                "INSERT INTO households(id,name,timezone,owner_user_id,created_at) VALUES (?,?,?,?,?)",
                (household_id, f"Synthetic Household {household_id}", "UTC", owner_user_id, now),
            )
            connection.execute(
                """INSERT INTO users(
                       id,household_id,email,password_hash,role,child_id,active,session_generation,created_at
                   ) VALUES (?,?,?,?,?,NULL,1,0,?)""",
                (
                    owner_user_id,
                    household_id,
                    f"synthetic-parent-{household_id}@invalid.example",
                    "synthetic-not-a-login-secret",
                    "PARENT_ADMIN",
                    now,
                ),
            )

            for child_offset in range(CHILDREN_PER_HOUSEHOLD):
                child_cursor = connection.execute(
                    "INSERT INTO children(household_id,name,active,created_at) VALUES (?,?,1,?)",
                    (household_id, f"Synthetic Child {household_id}-{child_offset + 1}", now),
                )
                child_id = int(child_cursor.lastrowid)
                child_user_id = owner_user_id + child_offset + 1
                connection.execute(
                    """INSERT INTO users(
                           id,household_id,email,password_hash,role,child_id,active,session_generation,created_at
                       ) VALUES (?,?,?,?,?,?,1,0,?)""",
                    (
                        child_user_id,
                        household_id,
                        f"synthetic-child-{household_id}-{child_offset + 1}@invalid.example",
                        "synthetic-not-a-login-secret",
                        "CHILD",
                        child_id,
                        now,
                    ),
                )
                chore_cursor = connection.execute(
                    """INSERT INTO chores(
                           household_id,owner_user_id,name,reward_cents,start_date,expires_at,
                           timeout_days,schedule_mode,schedule_interval,schedule_unit,
                           completion_mode,assignment_mode,archived_at,created_at
                       ) VALUES (?,NULL,?,?,?,NULL,NULL,'EVERY',1,'DAY','PER_CHILD','STATIC',NULL,?)""",
                    (household_id, f"Synthetic Chore {child_id}", 100, first_history_day.isoformat(), now),
                )
                chore_id = int(chore_cursor.lastrowid)
                connection.execute(
                    "INSERT INTO chore_allowed_children(chore_id,child_id) VALUES (?,?)",
                    (chore_id, child_id),
                )
                targets.append(FixtureTarget(household_id, owner_user_id, child_id, chore_id))

                for day_offset in range(config.history_days):
                    for_date = (first_history_day + timedelta(days=day_offset)).isoformat()
                    submission_cursor = connection.execute(
                        """INSERT INTO submissions(household_id,child_id,for_date,status,created_at)
                           VALUES (?,?,?,'APPROVED',?)""",
                        (household_id, child_id, for_date, now),
                    )
                    submission_id = int(submission_cursor.lastrowid)
                    connection.execute(
                        "INSERT INTO submission_items(submission_id,chore_id,status) VALUES (?,?,'APPROVED')",
                        (submission_id, chore_id),
                    )
                    completion_cursor = connection.execute(
                        """INSERT INTO completion_records(
                               household_id,child_id,chore_id,occurrence_key,date,status
                           ) VALUES (?,?,?,?,?,'APPROVED')""",
                        (
                            household_id,
                            child_id,
                            chore_id,
                            f"synthetic-history:{household_id}:{child_id}:{day_offset}",
                            for_date,
                        ),
                    )
                    connection.execute(
                        """INSERT INTO transactions(
                               household_id,child_id,completion_record_id,amount_cents,type,memo,
                               created_by_user_id,created_at
                           ) VALUES (?,?,?,?, 'CHORE_APPROVAL','synthetic history',?,?)""",
                        (
                            household_id,
                            child_id,
                            int(completion_cursor.lastrowid),
                            100,
                            owner_user_id,
                            now,
                        ),
                    )
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.close()
    return targets


def _record_operation(
    metrics: OperationMetrics,
    connection: sqlite3.Connection,
    operation,
) -> None:
    started = time.perf_counter()
    try:
        operation()
    except sqlite3.OperationalError as exc:
        try:
            connection.rollback()
        except sqlite3.Error:
            pass
        message = str(exc).lower()
        metrics.record(
            (time.perf_counter() - started) * 1000,
            error=True,
            locked="locked" in message or "busy" in message,
        )
    except BaseException:
        try:
            connection.rollback()
        except sqlite3.Error:
            pass
        metrics.record((time.perf_counter() - started) * 1000, error=True)
    else:
        metrics.record((time.perf_counter() - started) * 1000)


def _pace(deadline: float, interval_seconds: float) -> None:
    remaining = deadline - time.monotonic()
    if remaining > 0:
        time.sleep(min(interval_seconds, remaining))


def _parent_writer(
    database: Path,
    targets: Sequence[FixtureTarget],
    start: threading.Event,
    deadline_box: list[float],
    metrics: OperationMetrics,
) -> None:
    connection = _connect(database)
    sequence = 0
    try:
        start.wait()
        while time.monotonic() < deadline_box[0]:
            target = targets[sequence % len(targets)]
            occurrence_date = date(2100, 1, 1) + timedelta(days=sequence)

            def approve() -> None:
                connection.execute("BEGIN IMMEDIATE")
                cursor = connection.execute(
                    """INSERT INTO completion_records(
                           household_id,child_id,chore_id,occurrence_key,date,status
                       ) VALUES (?,?,?,?,?,'APPROVED')""",
                    (
                        target.household_id,
                        target.child_id,
                        target.chore_id,
                        f"synthetic-parent-write:{sequence}",
                        occurrence_date.isoformat(),
                    ),
                )
                connection.execute(
                    """INSERT INTO transactions(
                           household_id,child_id,completion_record_id,amount_cents,type,memo,
                           created_by_user_id,created_at
                       ) VALUES (?,?,?,?, 'CHORE_APPROVAL','synthetic concurrent approval',?,?)""",
                    (
                        target.household_id,
                        target.child_id,
                        int(cursor.lastrowid),
                        100,
                        target.parent_user_id,
                        datetime.now(UTC).isoformat(),
                    ),
                )
                connection.commit()

            _record_operation(metrics, connection, approve)
            sequence += 1
            _pace(deadline_box[0], 0.02)
    finally:
        connection.close()


def _child_writer(
    database: Path,
    targets: Sequence[FixtureTarget],
    start: threading.Event,
    deadline_box: list[float],
    metrics: OperationMetrics,
) -> None:
    connection = _connect(database)
    sequence = 0
    try:
        start.wait()
        while time.monotonic() < deadline_box[0]:
            target = targets[sequence % len(targets)]
            for_date = (date(2200, 1, 1) + timedelta(days=sequence)).isoformat()

            def submit() -> None:
                connection.execute("BEGIN IMMEDIATE")
                cursor = connection.execute(
                    """INSERT INTO submissions(household_id,child_id,for_date,status,created_at)
                       VALUES (?,?,?,'PENDING',?)""",
                    (target.household_id, target.child_id, for_date, datetime.now(UTC).isoformat()),
                )
                connection.execute(
                    "INSERT INTO submission_items(submission_id,chore_id,status) VALUES (?,?,'PENDING')",
                    (int(cursor.lastrowid), target.chore_id),
                )
                connection.commit()

            _record_operation(metrics, connection, submit)
            sequence += 1
            _pace(deadline_box[0], 0.02)
    finally:
        connection.close()


def _reader(
    database: Path,
    targets: Sequence[FixtureTarget],
    start: threading.Event,
    deadline_box: list[float],
    metrics: OperationMetrics,
) -> None:
    connection = _connect(database)
    sequence = 0
    try:
        start.wait()
        while time.monotonic() < deadline_box[0]:
            target = targets[sequence % len(targets)]

            def read_household_projection() -> None:
                connection.execute("BEGIN")
                connection.execute(
                    """SELECT s.id,s.for_date,s.status,si.status,c.name
                       FROM submissions AS s
                       JOIN submission_items AS si ON si.submission_id=s.id
                       JOIN chores AS c ON c.id=si.chore_id
                       WHERE s.household_id=? ORDER BY s.id DESC LIMIT 25""",
                    (target.household_id,),
                ).fetchall()
                connection.execute(
                    """SELECT COUNT(*),COALESCE(SUM(amount_cents),0)
                       FROM transactions WHERE household_id=? AND child_id=?""",
                    (target.household_id, target.child_id),
                ).fetchone()
                connection.commit()

            _record_operation(metrics, connection, read_household_projection)
            sequence += 1
            _pace(deadline_box[0], 0.01)
    finally:
        connection.close()


def _guarded_worker(worker, metrics: OperationMetrics, *args) -> None:
    """Convert thread-start/connection failures into the normal metric contract."""
    started = time.perf_counter()
    try:
        worker(*args, metrics)
    except sqlite3.OperationalError as exc:
        message = str(exc).lower()
        metrics.record(
            (time.perf_counter() - started) * 1000,
            error=True,
            locked="locked" in message or "busy" in message,
        )
    except BaseException:
        metrics.record((time.perf_counter() - started) * 1000, error=True)


def _combine_metric_snapshots(*snapshots: dict[str, int | float | None]) -> dict[str, int | float | None]:
    # Combined p95 is calculated by the caller from raw samples.  This helper is
    # only for count aggregation where summing cannot distort the observation.
    return {
        "attempts": sum(int(item["attempts"] or 0) for item in snapshots),
        "successes": sum(int(item["successes"] or 0) for item in snapshots),
        "errors": sum(int(item["errors"] or 0) for item in snapshots),
        "locked": sum(int(item["locked"] or 0) for item in snapshots),
    }


def _evaluate(operations: dict[str, dict[str, int | float | None]]) -> list[str]:
    failures: list[str] = []
    for name in ("parent_write", "child_write", "read"):
        result = operations[name]
        if int(result["successes"] or 0) < MIN_SUCCESSFUL_OPERATIONS:
            failures.append(f"{name}:insufficient_successes")
        if int(result["errors"] or 0):
            failures.append(f"{name}:errors")
        if int(result["locked"] or 0):
            failures.append(f"{name}:locked")
        p95 = result["latency_p95_ms"]
        limit = READ_P95_BUDGET_MS if name == "read" else WRITE_P95_BUDGET_MS
        if p95 is None or float(p95) > limit:
            failures.append(f"{name}:p95_budget")
    return failures


@contextmanager
def _wall_clock_limit(seconds: int) -> Iterator[None]:
    """Place a hard wall guard around setup, measurement, and cleanup on Linux."""
    if (
        threading.current_thread() is not threading.main_thread()
        or not hasattr(signal, "SIGALRM")
    ):
        yield
        return

    previous_handler = signal.getsignal(signal.SIGALRM)
    previous_timer = signal.getitimer(signal.ITIMER_REAL)

    def timeout_handler(_signum, _frame) -> None:
        raise TimeoutError("synthetic WAL probe exceeded its wall-clock budget")

    signal.signal(signal.SIGALRM, timeout_handler)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, *previous_timer)
        signal.signal(signal.SIGALRM, previous_handler)


def _run_measurement(config: ProbeConfig) -> dict[str, object]:
    config.validate()
    with tempfile.TemporaryDirectory(prefix="family-manager-sqlite-wal-", dir="/tmp") as temporary:
        scratch_root = Path(temporary).resolve()
        database = scratch_root / "synthetic-households.sqlite3"
        if database.exists():
            raise RuntimeError("temporary database unexpectedly already exists")
        database_url = f"sqlite:///{database}"

        with _isolated_application_environment(database_url, scratch_root):
            table_count = _initialize_real_schema(database_url)
            targets = _seed_histories(database, config)

            metrics = {
                "parent_write": OperationMetrics(),
                "child_write": OperationMetrics(),
                "read": OperationMetrics(),
            }
            start = threading.Event()
            deadline_box = [0.0]
            threads = [
                threading.Thread(
                    target=_guarded_worker,
                    args=(
                        _parent_writer,
                        metrics["parent_write"],
                        database,
                        targets,
                        start,
                        deadline_box,
                    ),
                    name="synthetic-parent-writer",
                    daemon=True,
                ),
                threading.Thread(
                    target=_guarded_worker,
                    args=(
                        _child_writer,
                        metrics["child_write"],
                        database,
                        targets,
                        start,
                        deadline_box,
                    ),
                    name="synthetic-child-writer",
                    daemon=True,
                ),
                threading.Thread(
                    target=_guarded_worker,
                    args=(_reader, metrics["read"], database, targets, start, deadline_box),
                    name="synthetic-reader",
                    daemon=True,
                ),
            ]
            for thread in threads:
                thread.start()
            deadline_box[0] = time.monotonic() + config.duration_seconds
            start.set()
            for thread in threads:
                thread.join(config.duration_seconds + BUSY_TIMEOUT_MS / 1000 + 1.0)

            operations = {name: metric.snapshot() for name, metric in metrics.items()}
            parent_raw = metrics["parent_write"].samples()
            child_raw = metrics["child_write"].samples()
            write_counts = _combine_metric_snapshots(operations["parent_write"], operations["child_write"])
            operations["write"] = {
                **write_counts,
                "latency_p95_ms": percentile_95([*parent_raw, *child_raw]),
            }

            connection = _connect(database)
            try:
                journal_mode = str(connection.execute("PRAGMA journal_mode").fetchone()[0]).lower()
                connection_synchronous = int(connection.execute("PRAGMA synchronous").fetchone()[0])
                integrity_check = str(connection.execute("PRAGMA integrity_check").fetchone()[0]).lower()
                foreign_key_violations = len(connection.execute("PRAGMA foreign_key_check").fetchall())
                checkpoint = connection.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone()
            finally:
                connection.close()

            failures = _evaluate(operations)
            if any(thread.is_alive() for thread in threads):
                failures.append("worker_deadline_exceeded")
            if journal_mode != "wal":
                failures.append("journal_mode_not_wal")
            if integrity_check != "ok":
                failures.append("integrity_check_failed")
            if foreign_key_violations:
                failures.append("foreign_key_check_failed")

            return {
                "event": "result",
                "passed": not failures,
                "failures": failures,
                "observational_only": True,
                "schema": {"source": "application_sqlalchemy_metadata", "table_count": table_count},
                "fixture": {
                    "synthetic_households": config.households,
                    "synthetic_children": len(targets),
                    "history_days_per_child": config.history_days,
                },
                "sqlite": {
                    "journal_mode": journal_mode,
                    "busy_timeout_ms": BUSY_TIMEOUT_MS,
                    "synchronous": connection_synchronous,
                    "integrity_check": integrity_check,
                    "foreign_key_violations": foreign_key_violations,
                    "wal_checkpoint": {
                        "busy": int(checkpoint[0]),
                        "log_frames": int(checkpoint[1]),
                        "checkpointed_frames": int(checkpoint[2]),
                    },
                },
                "operations": operations,
            }


def run_measurement(config: ProbeConfig) -> dict[str, object]:
    """Run against an internally created disposable database and return JSON-safe data."""
    with _wall_clock_limit(TOTAL_WALL_TIMEOUT_SECONDS):
        return _run_measurement(config)


def build_parser() -> argparse.ArgumentParser:
    parser = SafeArgumentParser(description=__doc__)
    parser.add_argument("--duration-seconds", type=float, default=DEFAULT_DURATION_SECONDS)
    parser.add_argument("--households", type=int, default=DEFAULT_HOUSEHOLDS)
    parser.add_argument("--history-days", type=int, default=DEFAULT_HISTORY_DAYS)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    config = ProbeConfig(
        duration_seconds=args.duration_seconds,
        households=args.households,
        history_days=args.history_days,
    )
    try:
        budget = declared_budget(config)
    except ValueError as exc:
        print(json.dumps({"event": "invalid_configuration", "error": str(exc)}, sort_keys=True))
        return 2

    print(json.dumps(budget, sort_keys=True), flush=True)
    try:
        result = run_measurement(config)
    except BaseException as exc:
        result = {
            "event": "result",
            "passed": False,
            "failures": [f"probe_failed:{type(exc).__name__}"],
            "observational_only": True,
        }
    print(json.dumps(result, sort_keys=True), flush=True)
    return 0 if result.get("passed") is True else 1


if __name__ == "__main__":
    raise SystemExit(main())
