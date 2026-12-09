#!/usr/bin/env python3
"""Disposable, offline staging rehearsal; not a production launcher."""

from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request


BACKEND = Path("/opt/fm/backend")
PROBE = Path("/opt/fm/ops/sqlite/check_staging_runtime.py")
SERVER_CODE = (
    "import os,runpy;"
    "m=runpy.run_path('/opt/fm/ops/sqlite/staging/rehearse.py');"
    "m['_serve_inherited_listener'](int(os.environ.pop('FM_LISTENER_FD')))"
)


class RehearsalFailure(RuntimeError):
    def __init__(self, failure_class: str) -> None:
        super().__init__(failure_class)
        self.failure_class = failure_class


def _private_environment(database: Path, storage: Path, home: Path) -> dict[str, str]:
    secret = secrets.token_urlsafe(48)
    totp = secrets.token_urlsafe(48)
    return {
        "APP_ENV": "production",
        "DATABASE_URL": f"sqlite:///{database}",
        "FAMILY_TREE_STORAGE_ROOT": str(storage),
        "HOME": str(home),
        "LOG_LEVEL": "WARNING",
        "NATIVE_PUSH_ENABLED": "false",
        "PASSWORD_RESET_ENABLED": "false",
        "PLATFORM_TOTP_ACTIVE_KEY_VERSION": "rehearsal",
        "PLATFORM_TOTP_ENCRYPTION_KEYS": f"rehearsal:{totp}",
        "PYTHONNOUSERSITE": "1",
        "REGISTRATION_ENABLED": "false",
        "SECRET_KEY": secret,
        "SESSION_COOKIE_SECURE": "true",
    }


def _replace_environment(values: dict[str, str]) -> None:
    os.environ.clear()
    os.environ.update(values)


def _load_probe():
    spec = importlib.util.spec_from_file_location("staging_sqlite_probe", PROBE)
    if spec is None or spec.loader is None:
        raise RehearsalFailure("runtime_guard_unavailable")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _serve_inherited_listener(socket_fd: int) -> None:
    if os.geteuid() == 0:
        raise RehearsalFailure("root_execution_rejected")
    try:
        listener = socket.socket(fileno=socket_fd)
        address = listener.getsockname()
        if (
            listener.family != socket.AF_INET
            or listener.type & socket.SOCK_STREAM != socket.SOCK_STREAM
            or len(address) != 2
            or address[0] != "127.0.0.1"
        ):
            raise RehearsalFailure("inherited_listener_invalid")
        # Guard this exact process before importing any application module.
        if _load_probe().check_runtime().get("status") != "PASS":
            raise RehearsalFailure("runtime_guard_hold")

        os.chdir(BACKEND)
        sys.path.insert(0, str(BACKEND))
        import uvicorn
        from app.main import app

        server = uvicorn.Server(
            uvicorn.Config(app, host="127.0.0.1", log_level="warning", access_log=False)
        )
        server.run(sockets=[listener])
    finally:
        with contextlib.suppress(OSError):
            listener.close()


def _migrate_and_seed(environment: dict[str, str]) -> tuple[object, str]:
    _replace_environment(environment)
    os.chdir(BACKEND)
    sys.path.insert(0, str(BACKEND))

    from alembic import command
    from alembic.config import Config
    from alembic.script import ScriptDirectory
    from app.db import get_session_factory
    from app.models import Household, User
    from app.models.enums import UserRole
    from app.models.family_tree import (
        FamilyTreeCollection,
        FamilyTreeMediaAsset,
        FamilyTreeMediaReference,
        FamilyTreePerson,
    )
    from app.services.family_tree import storage

    alembic_config = Config(str(BACKEND / "alembic.ini"))
    alembic_config.set_main_option("script_location", str(BACKEND / "alembic"))
    command.upgrade(alembic_config, "head")
    expected_revision = ScriptDirectory.from_config(alembic_config).get_current_head()
    if not expected_revision:
        raise RehearsalFailure("migration_revision_missing")

    database_url = environment["DATABASE_URL"]
    media_bytes = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDAT\x08\xd7c\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    object_key = storage.write(media_bytes)
    factory = get_session_factory(database_url)
    with factory() as session:
        session.add(Household(id=1, name="Synthetic Household", timezone="UTC", owner_user_id=1))
        session.flush()
        session.add(User(
            id=1,
            household_id=1,
            email="owner@example.invalid",
            password_hash=secrets.token_urlsafe(48),
            role=UserRole.PARENT_ADMIN,
            active=True,
        ))
        session.flush()
        session.add(FamilyTreeCollection(
            id=1,
            household_id=1,
            title="Synthetic Collection",
            revision=1,
            created_by_user_id=1,
        ))
        session.flush()
        session.add(FamilyTreePerson(
            id=1,
            household_id=1,
            collection_id=1,
            facts={"name": "Synthetic Person"},
            search_text="synthetic person",
            created_by_user_id=1,
        ))
        session.flush()
        session.add(FamilyTreeMediaAsset(
            id=1,
            household_id=1,
            collection_id=1,
            created_by_user_id=1,
            object_key=object_key,
            mime_type="image/png",
            byte_size=len(media_bytes),
            checksum=hashlib.sha256(media_bytes).hexdigest(),
            width=1,
            height=1,
            state="ready",
        ))
        session.flush()
        session.add(FamilyTreeMediaReference(
            id=1,
            household_id=1,
            collection_id=1,
            created_by_user_id=1,
            asset_id=1,
            person_id=1,
            role="primary",
        ))
        session.flush()
        session.commit()
    return factory, expected_revision


def _verify_restore(database: Path, storage_root: Path, revision: str) -> None:
    import sqlite3

    from app.services.family_tree import storage

    with sqlite3.connect(database) as connection:
        actual_revision = connection.execute("SELECT version_num FROM alembic_version").fetchone()
        lineage = connection.execute(
            "SELECT h.owner_user_id,u.household_id FROM households h JOIN users u ON u.id=h.owner_user_id"
        ).fetchone()
        media = connection.execute(
            "SELECT object_key,checksum,byte_size FROM family_tree_media_assets WHERE state='ready'"
        ).fetchone()
    if actual_revision != (revision,) or lineage != (1, 1):
        raise RehearsalFailure("restored_database_verification_failed")
    if media is None:
        raise RehearsalFailure("restored_media_missing")
    os.environ["FAMILY_TREE_STORAGE_ROOT"] = str(storage_root)
    content = storage.read(media[0])
    if not content or len(content) != media[2] or hashlib.sha256(content).hexdigest() != media[1]:
        raise RehearsalFailure("restored_media_verification_failed")


def _healthcheck(environment: dict[str, str]) -> None:
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", 0))
    listener.listen(128)
    port = listener.getsockname()[1]
    process = None
    try:
        child_environment = dict(environment)
        child_environment["FM_LISTENER_FD"] = str(listener.fileno())
        process = subprocess.Popen(
            [sys.executable, "-I", "-B", "-c", SERVER_CODE],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            pass_fds=(listener.fileno(),),
            env=child_environment,
        )
        listener.close()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RehearsalFailure("application_start_failed")
            try:
                with opener.open(f"http://127.0.0.1:{port}/health/ready", timeout=1) as response:
                    payload = json.load(response)
                    if (
                        response.status == 200
                        and payload.get("status") == "ok"
                        and payload.get("checks", {}).get("database", {}).get("status") == "ok"
                    ):
                        return
                    raise RehearsalFailure("readiness_check_failed")
            except RehearsalFailure:
                raise
            except Exception:
                time.sleep(0.1)
        raise RehearsalFailure("application_start_timeout")
    finally:
        listener.close()
        if process is not None:
            if process.poll() is None:
                process.send_signal(signal.SIGTERM)
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=2)


def _rehearse() -> dict[str, object]:
    if os.geteuid() == 0:
        raise RehearsalFailure("root_execution_rejected")
    if _load_probe().check_runtime().get("status") != "PASS":
        raise RehearsalFailure("runtime_guard_hold")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="fm-staging-", dir="/tmp") as temporary:
        root = Path(temporary)
        source_database = root / "source.sqlite"
        source_storage = root / "source-storage"
        home = root / "home"
        source_storage.mkdir(mode=0o700)
        home.mkdir(mode=0o700)
        environment = _private_environment(source_database, source_storage, home)
        factory, revision = _migrate_and_seed(environment)

        from app.services.family_tree import recovery

        backup_target = root / "backup"
        restore_target = root / "restore"
        manifest = recovery.backup(source_database, backup_target, factory, retention_days=1)
        restored = recovery.rehearse(backup_target, restore_target, scratch_root=root)
        if restored.get("snapshot_id") != manifest.get("snapshot_id"):
            raise RehearsalFailure("restored_lineage_mismatch")
        if restored.get("objects_verified", 0) < 1:
            raise RehearsalFailure("backup_media_not_exercised")
        restored_database = restore_target / "database.sqlite"
        _verify_restore(restored_database, restore_target, revision)
        server_environment = _private_environment(restored_database, restore_target, home)
        _healthcheck(server_environment)
        return {
            "status": "PASS",
            "scope": "staging_disposable_rehearsal_only",
            "checks": {
                "alembic_head": "ok",
                "backup_restore": "ok",
                "migration_lineage": "ok",
                "media_readback": "ok",
                "readiness": "ok",
            },
            "objects_verified": restored["objects_verified"],
            "migration_revision": revision,
        }


def main(argv: list[str] | None = None) -> int:
    arguments = sys.argv[1:] if argv is None else argv
    if arguments:
        print(json.dumps({"status": "HOLD", "reason": "invalid_arguments"}, separators=(",", ":"), sort_keys=True))
        return 2
    sink = io.StringIO()
    try:
        with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            result = _rehearse()
        code = 0
    except RehearsalFailure as exc:
        result = {"status": "HOLD", "reason": exc.failure_class}
        code = 1
    except BaseException:
        result = {"status": "HOLD", "reason": "rehearsal_failed"}
        code = 1
    print(json.dumps(result, separators=(",", ":"), sort_keys=True))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
