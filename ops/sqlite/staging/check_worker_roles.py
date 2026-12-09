#!/usr/bin/env python3
"""Offline, synthetic proof that the three bounded worker roles stay inert."""

from __future__ import annotations

import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import sqlite3
import subprocess
import sys
import tempfile


BACKEND = Path("/opt/fm/backend")
REHEARSAL = Path("/opt/fm/ops/sqlite/staging/rehearse.py")
PYTHON = Path("/opt/fm/venv/bin/python")
TABLES = (
    "notifications", "notification_delivery_attempts", "push_subscriptions",
    "native_push_subscriptions", "password_reset_deliveries",
    "account_registration_deliveries")
ROLES = {
    "scheduler": ("run_notification_scheduler.py", ()),
    "push": ("process_push_deliveries.py", ()),
    "mail": ("process_password_reset_mail.py",
             ("--batch-size=1", "--cleanup", "--log-counts-only")),
}


class Hold(RuntimeError):
    pass

def _rehearsal() -> dict[str, object]:
    return runpy.run_path(str(REHEARSAL))

def _guard(module: dict[str, object]) -> None:
    if os.geteuid() == 0:
        raise Hold("root")
    probe = module["_load_probe"]()
    if probe.check_runtime().get("status") != "PASS":
        raise Hold("runtime")

def _audit(database: Path):
    expected = database.resolve()
    state = {"connections": 0, "forbidden": 0}
    def hook(event: str, args: tuple[object, ...]) -> None:
        if event == "sqlite3.connect":
            try:
                actual = Path(os.fspath(args[0])).resolve()
            except (IndexError, TypeError, ValueError, OSError) as exc:
                state["forbidden"] += 1
                raise Hold("database") from exc
            if actual != expected:
                state["forbidden"] += 1
                raise Hold("database")
            state["connections"] += 1
        elif event in {"socket.connect", "subprocess.Popen", "os.system"}:
            state["forbidden"] += 1
            raise Hold("external_io")

    sys.addaudithook(hook)
    return state

def _worker() -> None:
    role = os.environ.pop("FM_SYNTHETIC_WORKER_ROLE", "")
    database_text = os.environ.pop("FM_SYNTHETIC_WORKER_DB", "")
    if role not in ROLES or not database_text:
        raise Hold("role")
    module = _rehearsal()
    _guard(module)  # This exact process is guarded before any app import.
    database = Path(database_text)
    state = _audit(database)
    script_name, arguments = ROLES[role]
    script = Path(__file__).resolve().parents[3] / "backend" / "scripts" / script_name
    if script.resolve().parent != script.parent.resolve() or not script.is_file():
        raise Hold("script")
    os.chdir(BACKEND)
    sys.path.insert(0, str(BACKEND))
    sys.argv = [str(script), *arguments]
    runpy.run_path(str(script), run_name="__main__")
    if state["forbidden"]:
        raise Hold("forbidden_io")
    if state["connections"] < 1:
        raise Hold("database_unused")

def _environment(module: dict[str, object], database: Path, root: Path) -> dict[str, str]:
    storage, home = root / "storage", root / "home"
    storage.mkdir(mode=0o700)
    home.mkdir(mode=0o700)
    values = module["_private_environment"](database, storage, home)
    values.update({key: "" for key in (
        "PUSH_VAPID_PUBLIC_KEY", "PUSH_VAPID_PRIVATE_KEY",
        "NATIVE_PUSH_ACCESS_TOKEN", "PASSWORD_RESET_TOKEN_KEYS",
        "PASSWORD_RESET_ACTIVE_TOKEN_KEY_VERSION",
        "PASSWORD_RESET_RATE_LIMIT_PEPPER",
    )})
    return values

def _migrate(environment: dict[str, str]) -> str:
    os.environ.clear()
    os.environ.update(environment)
    os.chdir(BACKEND)
    sys.path.insert(0, str(BACKEND))
    from alembic import command
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    config = Config(str(BACKEND / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND / "alembic"))
    command.upgrade(config, "head")
    head = ScriptDirectory.from_config(config).get_current_head()
    if not head:
        raise Hold("head")
    return head

def _verify(database: Path, head: str) -> None:
    with sqlite3.connect(database) as connection:
        if connection.execute("PRAGMA foreign_key_check").fetchall():
            raise Hold("foreign_keys")
        if connection.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise Hold("integrity")
        revision = connection.execute("SELECT version_num FROM alembic_version").fetchone()
        if revision != (head,):
            raise Hold("head")
        for table in TABLES:
            if connection.execute(f'SELECT count(*) FROM "{table}"').fetchone() != (0,):
                raise Hold("rows")

def _validate(role: str, payload: object) -> None:
    if role == "scheduler" and payload != {}:
        raise Hold("scheduler")
    if role == "push":
        if (not isinstance(payload, dict) or payload.get("browser") != {}
                or payload.get("native") != {}):
            raise Hold("push")
        metrics = payload.get("browser_metrics")
        if (not isinstance(metrics, dict) or metrics.get("claims") != 0
                or metrics.get("sends") != 0):
            raise Hold("push_metrics")
    if role == "mail" and (not isinstance(payload, dict) or any(payload.values())):
        raise Hold("mail")

def _main() -> None:
    if sys.argv[1:]:
        raise Hold("arguments")
    module = _rehearsal()
    _guard(module)  # Parent is guarded before migration imports application code.
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="fm-worker-roles-", dir="/tmp") as name:
        root, database = Path(name), Path(name) / "synthetic.sqlite"
        environment = _environment(module, database, root)
        head = _migrate(environment)
        _verify(database, head)
        code = ("import os,runpy;"
                "m=runpy.run_path(os.environ.pop('FM_SYNTHETIC_HARNESS'));"
                "m['_worker']()")
        for role in ROLES:
            child = dict(environment)
            child.update(FM_SYNTHETIC_HARNESS=str(Path(__file__).resolve()),
                         FM_SYNTHETIC_WORKER_ROLE=role,
                         FM_SYNTHETIC_WORKER_DB=str(database))
            result = subprocess.run(
                [str(PYTHON), "-I", "-B", "-c", code], env=child,
                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=25,
            )
            if result.returncode or result.stderr.strip():
                raise Hold("worker")
            lines = [line for line in result.stdout.splitlines() if line.strip()]
            if len(lines) != 1:
                raise Hold("output")
            _validate(role, json.loads(lines[0]))
            _verify(database, head)

if __name__ == "__main__":
    sink = io.StringIO()
    try:
        with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            _main()
        print("PASS")
    except BaseException:
        print("HOLD")
        sys.exit(1)
