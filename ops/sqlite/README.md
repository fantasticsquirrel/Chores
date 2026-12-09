# Synthetic SQLite WAL observation

`wal_measure.py` is a small, bounded concurrency observation for the current
Family Manager application schema. It creates a private temporary directory,
initializes the real SQLAlchemy metadata there, seeds fictional household
history, and runs exactly one parent writer, one child writer, and one reader.
It never accepts a database path and overrides inherited application storage
configuration before importing the application.

Run from the repository root with the reviewed backend interpreter:

```bash
PYTHONPATH=backend /var/ralph-projects/chore_tracking/.venv/bin/python \
  ops/sqlite/wal_measure.py
```

The first JSON line predeclares the observational budget. The second reports
attempt/success/error/lock counts and nearest-rank p95 latency for parent writes,
child writes, all writes, and reads, plus WAL/integrity results. The command
returns nonzero for setup failures, lock/errors, insufficient samples, latency
budget misses, a stuck worker, non-WAL mode, or integrity/foreign-key failures.
The entire setup/run/cleanup has a 45-second hard wall guard. Disposable schema
DDL uses `synchronous=OFF` to avoid irrelevant setup fsync load; measured raw
connections use SQLite's normal default and report the observed setting.

Defaults take about one second of measured concurrency. Bounds are enforced:
0.2–5 seconds, 1–8 synthetic households, and 1–60 history days per child. Keep
the default small run on shared hosts. This is synthetic observational evidence,
not a production SLO, throughput benchmark, or capacity approval.

Focused tests:

```bash
PYTHONPATH=backend /var/ralph-projects/chore_tracking/.venv/bin/python \
  -m pytest -q ops/sqlite/tests/test_wal_measure.py
```
