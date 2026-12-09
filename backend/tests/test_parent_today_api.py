from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import logging
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select

from household_fixtures import household_with_owner

from app.config import get_settings
from app.db import get_engine, get_session_factory, initialize_database
from app.main import app
from app.models import (
    Child,
    Chore,
    ChoreAllowedChild,
    HomeschoolAttendance,
    HomeschoolSubject,
    Module,
    Notification,
    Submission,
    SubmissionItem,
    Transaction,
    User,
    UserModuleAccess,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    ScheduleMode,
    SubmissionStatus,
    TransactionType,
    UserRole,
)
from app.security import hash_password
from app.services.modules import ModuleService, module_keys

NOW = datetime(2026, 3, 8, 12, 0, tzinfo=UTC)
TODAY = date(2026, 3, 8)


def _configure(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'parent-today.sqlite3'}")
    monkeypatch.setenv("SECRET_KEY", "t" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()


def _chore(household_id: int, name: str, *, start_date: date = TODAY) -> Chore:
    return Chore(
        household_id=household_id,
        name=name,
        reward_cents=100,
        start_date=start_date,
        schedule_mode=ScheduleMode.NONE,
        schedule_interval=None,
        schedule_unit=None,
        completion_mode=CompletionMode.PER_CHILD,
        assignment_mode=AssignmentMode.STATIC,
    )


def _seed(tmp_path: Path, monkeypatch, *, child_count: int = 5, chore_count: int = 5) -> dict[str, object]:
    _configure(tmp_path, monkeypatch)
    settings = get_settings()
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)
    with factory() as session:
        household = household_with_owner(session, name="Home", timezone="America/New_York")
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        owner.email = "parent-today@example.test"
        owner.password_hash = hash_password("password123")

        other = household_with_owner(session, name="Other", timezone="Pacific/Auckland")
        children = [Child(household_id=household.id, name=f"Child {index}", active=True) for index in range(child_count)]
        inactive = Child(household_id=household.id, name="Inactive", active=False)
        session.add_all([*children, inactive])
        session.flush()

        chores = [_chore(household.id, f"Chore {index}") for index in range(chore_count)]
        session.add_all(chores)
        session.flush()
        restricted = _chore(household.id, "Restricted")
        session.add(restricted)
        session.flush()
        session.add(ChoreAllowedChild(chore_id=restricted.id, child_id=children[-1].id))

        submissions = []
        for index in range(4):
            submission = Submission(
                household_id=household.id,
                child_id=children[index % len(children)].id,
                for_date=TODAY,
                status=SubmissionStatus.PENDING,
            )
            session.add(submission)
            session.flush()
            session.add(SubmissionItem(submission_id=submission.id, chore_id=chores[index].id, status=SubmissionStatus.PENDING))
            submissions.append(submission)

        subject = HomeschoolSubject(household_id=household.id, name="Math", color="#112233", active=True)
        session.add(subject)
        session.flush()
        session.add(
            HomeschoolAttendance(
                household_id=household.id,
                child_id=children[0].id,
                subject_id=subject.id,
                date=TODAY,
                present=True,
                comment="",
            )
        )

        session.add_all(
            [
                Transaction(household_id=household.id, child_id=children[0].id, amount_cents=500, type=TransactionType.BONUS),
                Transaction(household_id=household.id, child_id=inactive.id, amount_cents=-100, type=TransactionType.PAYMENT),
            ]
        )
        ModuleService().ensure_catalog(session)
        session.flush()
        session.add_all(
            [
                UserModuleAccess(user_id=owner.id, module_key="chores", can_view=True, can_manage=False),
                UserModuleAccess(user_id=owner.id, module_key="homeschool", can_view=True, can_manage=False),
                UserModuleAccess(user_id=owner.id, module_key="recipes", can_view=False, can_manage=False),
            ]
        )
        for index in range(5):
            session.add(
                Notification(
                    household_id=household.id,
                    user_id=owner.id,
                    child_id=children[index % len(children)].id,
                    module_key="chores" if index != 1 else "homeschool",
                    category="general",
                    severity="info",
                    title=f"Visible {index}",
                    body="",
                    link_url="",
                    created_at=NOW.replace(tzinfo=None) + timedelta(minutes=index),
                    in_app_visible=True,
                )
            )
        session.add_all(
            [
                Notification(household_id=household.id, user_id=owner.id, module_key="recipes", title="Revoked module", read_at=None),
                Notification(household_id=household.id, user_id=owner.id, module_key="chores", title="Already read", read_at=NOW.replace(tzinfo=None)),
                Notification(household_id=household.id, user_id=owner.id, module_key="chores", title="Expired", expires_at=NOW.replace(tzinfo=None)),
                Notification(household_id=other.id, user_id=owner.id, module_key="chores", title="Wrong household"),
            ]
        )
        session.commit()
        return {
            "household_id": household.id,
            "owner_id": owner.id,
            "child_ids": [child.id for child in children],
            "submission_ids": [submission.id for submission in submissions],
            "chore_count": chore_count,
        }


def _login(client: TestClient) -> None:
    response = client.post(
        "/chore-api/auth/login",
        json={"email": "parent-today@example.test", "password": "password123"},
    )
    assert response.status_code == 200


def _fixed_clock(monkeypatch) -> None:
    monkeypatch.setattr("app.services.parent_today.utc_now", lambda: NOW)


def test_module_service_read_only_visibility_matches_repaired_catalog_without_writes(
    tmp_path: Path,
    monkeypatch,
) -> None:
    _configure(tmp_path, monkeypatch)
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Read only", timezone="UTC")
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        service = ModuleService()
        flush_count = 0
        flush = session.flush

        def observe_flush(*args, **kwargs):
            nonlocal flush_count
            flush_count += 1
            return flush(*args, **kwargs)

        monkeypatch.setattr(session, "flush", observe_flush)
        session.autoflush = True
        owner.email = "pending-read-only@example.test"

        read_only_keys = module_keys(
            service.list_effective_modules(session, owner, read_only=True)
        )

        assert flush_count == 0
        assert session.scalar(select(func.count()).select_from(Module)) == 0
        repaired_keys = module_keys(service.list_effective_modules(session, owner))
        assert read_only_keys == repaired_keys
        assert flush_count > 0
        assert session.scalar(select(func.count()).select_from(Module)) > 0


def test_parent_today_visibility_matches_canonical_read_only_policy(
    tmp_path: Path,
    monkeypatch,
) -> None:
    data = _seed(tmp_path, monkeypatch)
    _fixed_clock(monkeypatch)
    factory = get_session_factory(get_settings().database_url)
    service = ModuleService()
    with factory() as session:
        owner = session.get(User, data["owner_id"])
        assert owner is not None
        service.set_household_access(
            session,
            household_id=owner.household_id,
            module_key="chores",
            enabled=False,
        )
        session.commit()
        canonical_keys = set(
            module_keys(service.list_effective_modules(session, owner, read_only=True))
        )

    import app.services.parent_today as today_service

    calls: list[bool] = []
    visible_keys: set[str] = set()
    list_effective_modules = ModuleService.list_effective_modules
    inbox_section = today_service._inbox_section

    def observe_policy(self, session, user, *, read_only=False):
        calls.append(read_only)
        return list_effective_modules(self, session, user, read_only=read_only)

    def observe_inbox(session, user, now, module_keys):
        visible_keys.update(module_keys)
        return inbox_section(session, user, now, module_keys)

    monkeypatch.setattr(ModuleService, "list_effective_modules", observe_policy)
    monkeypatch.setattr(today_service, "_inbox_section", observe_inbox)
    with factory() as session:
        owner = session.get(User, data["owner_id"])
        assert owner is not None
        result = today_service.build_parent_today(session, owner, None, now=NOW)

    assert calls == [True]
    assert visible_keys == canonical_keys
    assert "chores" not in canonical_keys
    assert [key.value for key in result.sections] == ["homeschool", "inbox"]
    assert result.household is None


def test_parent_today_full_contract_scope_ordering_filters_and_household_semantics(tmp_path: Path, monkeypatch) -> None:
    data = _seed(tmp_path, monkeypatch)
    _fixed_clock(monkeypatch)
    with TestClient(app) as client:
        _login(client)
        response = client.get("/chore-api/parent/today?date=2099-01-01&household_id=999")

    assert response.status_code == 200
    payload = response.json()
    assert payload["date"] == "2026-03-08"
    assert payload["timezone"] == "America/New_York"
    assert payload["next_day_at"] == "2026-03-09T04:00:00Z"
    assert payload["household"] == {"active_children": 5, "total_owed_cents": 400}
    assert list(payload["sections"]) == ["approvals", "due", "homeschool", "inbox"]

    approvals = payload["sections"]["approvals"]
    assert approvals["count"] == 4
    assert [row["id"] for row in approvals["samples"]] == data["submission_ids"][:3]
    assert all(row["count"] == 1 for row in approvals["samples"])

    due = payload["sections"]["due"]
    assert due["count"] == (5 * int(data["chore_count"])) - 4 + 1
    assert len(due["samples"]) == 3
    assert [row["child_id"] for row in due["samples"]] == data["child_ids"][:3]

    homeschool = payload["sections"]["homeschool"]
    assert homeschool["count"] == 4
    assert [row["child_id"] for row in homeschool["samples"]] == data["child_ids"][1:4]
    inbox = payload["sections"]["inbox"]
    assert inbox["count"] == 5
    assert [row["label"] for row in inbox["samples"]] == ["Visible 4", "Visible 3", "Visible 2"]


def test_parent_today_enforces_parent_role_and_live_feature_revocation_without_forbidden_queries(tmp_path: Path, monkeypatch) -> None:
    data = _seed(tmp_path, monkeypatch)
    _fixed_clock(monkeypatch)
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        child = session.get(Child, data["child_ids"][0])
        assert child is not None
        session.add(
            User(
                household_id=data["household_id"],
                email="today-child@example.test",
                password_hash=hash_password("password123"),
                role=UserRole.CHILD,
                child_id=child.id,
            )
        )
        session.commit()

    with TestClient(app) as client:
        assert client.get("/chore-api/parent/today").status_code == 401
        child_login = client.post("/chore-api/auth/login", json={"email": "today-child@example.test", "password": "password123"})
        assert child_login.status_code == 200
        denied = client.get("/chore-api/parent/today")
        assert denied.status_code == 403
        assert denied.json() == {"detail": "Forbidden."}

        _login(client)
        with factory() as session:
            for key in ("chores", "homeschool"):
                row = session.get(UserModuleAccess, {"user_id": data["owner_id"], "module_key": key})
                assert row is not None
                row.can_view = False
            session.commit()

        import app.services.parent_today as service

        monkeypatch.setattr(service, "_approvals_section", lambda *_args: (_ for _ in ()).throw(AssertionError("forbidden approvals queried")))
        monkeypatch.setattr(service, "_due_section", lambda *_args: (_ for _ in ()).throw(AssertionError("forbidden due queried")))
        monkeypatch.setattr(service, "_homeschool_section", lambda *_args: (_ for _ in ()).throw(AssertionError("forbidden homeschool queried")))
        revoked = client.get("/chore-api/parent/today")

    assert revoked.status_code == 200
    assert revoked.json()["household"] is None
    assert list(revoked.json()["sections"]) == ["inbox"]
    assert revoked.json()["sections"]["inbox"] == {"status": "ok", "count": 0, "samples": []}


def test_parent_today_section_retry_is_independent_sanitized_and_auth_faults_are_not_downgraded(
    tmp_path: Path,
    monkeypatch,
    caplog,
) -> None:
    _seed(tmp_path, monkeypatch)
    _fixed_clock(monkeypatch)
    import app.services.parent_today as service

    sensitive_error = "SELECT users.email WHERE email = private-parent@example.test"
    real_due = service._due_section
    caplog.set_level(logging.ERROR)
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        owner = session.scalar(select(User).where(User.email == "parent-today@example.test"))
        assert owner is not None
        monkeypatch.setattr(
            service,
            "_due_section",
            lambda *_args: (_ for _ in ()).throw(RuntimeError(sensitive_error)),
        )
        full = service.build_parent_today(session, owner, None, now=NOW)
        retry = service.build_parent_today(
            session,
            owner,
            service.TodaySectionKey.DUE,
            now=NOW,
        )
        assert full.sections[service.TodaySectionKey.DUE].model_dump() == {
            "status": "unavailable"
        }
        assert full.sections[service.TodaySectionKey.APPROVALS].status == "ok"
        assert {
            key.value: section.model_dump() for key, section in retry.sections.items()
        } == {"due": {"status": "unavailable"}}
        assert retry.household is not None
        assert retry.household.model_dump() == {
            "active_children": 5,
            "total_owed_cents": 400,
        }

        monkeypatch.setattr(
            service,
            "_due_section",
            lambda *_args: (_ for _ in ()).throw(
                HTTPException(status_code=403, detail="Scope revoked.")
            ),
        )
        with pytest.raises(HTTPException) as auth_fault:
            service.build_parent_today(
                session,
                owner,
                service.TodaySectionKey.DUE,
                now=NOW,
            )
        assert auth_fault.value.status_code == 403
        assert auth_fault.value.detail == "Scope revoked."
        monkeypatch.setattr(service, "_due_section", real_due)

    assert sensitive_error not in caplog.text
    assert "private-parent@example.test" not in caplog.text


def test_parent_today_household_summary_failure_is_independent_sanitized_and_auth_errors_propagate(
    tmp_path: Path,
    monkeypatch,
    caplog,
) -> None:
    _seed(tmp_path, monkeypatch)
    _fixed_clock(monkeypatch)
    import app.services.parent_today as service

    sensitive_error = "SELECT transactions WHERE owner = private-parent@example.test"
    caplog.set_level(logging.ERROR)
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        owner = session.scalar(select(User).where(User.email == "parent-today@example.test"))
        assert owner is not None
        monkeypatch.setattr(
            service,
            "_household_summary",
            lambda *_args: (_ for _ in ()).throw(RuntimeError(sensitive_error)),
        )
        result = service.build_parent_today(session, owner, None, now=NOW)
        assert result.household is None
        assert all(
            section.status == "ok"
            for section in result.sections.values()
        )

        monkeypatch.setattr(
            service,
            "_household_summary",
            lambda *_args: (_ for _ in ()).throw(
                HTTPException(status_code=403, detail="Scope revoked.")
            ),
        )
        with pytest.raises(HTTPException) as auth_fault:
            service.build_parent_today(session, owner, service.TodaySectionKey.DUE, now=NOW)

    assert auth_fault.value.status_code == 403
    assert auth_fault.value.detail == "Scope revoked."
    assert sensitive_error not in caplog.text
    assert "private-parent@example.test" not in caplog.text


def test_parent_today_grant_load_failure_fails_closed_without_sensitive_logging_and_auth_errors_propagate(
    tmp_path: Path,
    monkeypatch,
    caplog,
) -> None:
    _seed(tmp_path, monkeypatch)
    _fixed_clock(monkeypatch)
    sensitive_error = "SELECT user_module_access WHERE email = private-parent@example.test"
    caplog.set_level(logging.ERROR)
    import app.services.parent_today as service

    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        owner = session.scalar(select(User).where(User.email == "parent-today@example.test"))
        assert owner is not None

        def fail_grant_load(*_args, **_kwargs):
            raise RuntimeError(sensitive_error)

        monkeypatch.setattr(ModuleService, "list_effective_modules", fail_grant_load)
        with pytest.raises(RuntimeError) as failed:
            service.build_parent_today(session, owner, None, now=NOW)
        assert str(failed.value) == "Parent Today permissions unavailable."
        assert failed.value.__suppress_context__

        def deny_grant_load(*_args, **_kwargs):
            raise HTTPException(status_code=403, detail="Scope revoked.")

        monkeypatch.setattr(ModuleService, "list_effective_modules", deny_grant_load)
        with pytest.raises(HTTPException) as auth_fault:
            service.build_parent_today(session, owner, None, now=NOW)

    assert auth_fault.value.status_code == 403
    assert auth_fault.value.detail == "Scope revoked."
    assert sensitive_error not in caplog.text
    assert "private-parent@example.test" not in caplog.text


def test_parent_today_due_matches_established_eligibility_and_read_is_query_bounded_without_writes(tmp_path: Path, monkeypatch) -> None:
    data = _seed(tmp_path, monkeypatch, child_count=5, chore_count=6)
    _fixed_clock(monkeypatch)
    engine = get_engine(get_settings().database_url)
    statements: list[str] = []

    def record(_connection, _cursor, statement, _parameters, _context, _executemany) -> None:
        statements.append(statement.lstrip().split(None, 1)[0].upper())

    with TestClient(app) as client:
        _login(client)
        event.listen(engine, "before_cursor_execute", record)
        try:
            first = client.get("/chore-api/parent/today?section=due")
        finally:
            event.remove(engine, "before_cursor_execute", record)
        assert first.status_code == 200
        first_query_count = statements.count("SELECT")
        assert first_query_count <= 16
        assert not ({"INSERT", "UPDATE", "DELETE"} & set(statements))

        expected = 0
        for child_id in data["child_ids"]:
            eligible = client.get(f"/chore-api/children/me/eligible-chores?date={TODAY.isoformat()}&child_id={child_id}")
            assert eligible.status_code == 200
            expected += len(eligible.json())
        assert first.json()["sections"]["due"]["count"] == expected

        factory = get_session_factory(get_settings().database_url)
        with factory() as session:
            extra_children = [Child(household_id=data["household_id"], name=f"Extra {index}", active=True) for index in range(20)]
            extra_chores = [_chore(int(data["household_id"]), f"Extra chore {index}") for index in range(20)]
            session.add_all([*extra_children, *extra_chores])
            session.commit()

        statements.clear()
        event.listen(engine, "before_cursor_execute", record)
        try:
            grown = client.get("/chore-api/parent/today?section=due")
        finally:
            event.remove(engine, "before_cursor_execute", record)
        assert grown.status_code == 200
        assert statements.count("SELECT") == first_query_count
        assert not ({"INSERT", "UPDATE", "DELETE"} & set(statements))
        assert len(grown.json()["sections"]["due"]["samples"]) == 3

    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        assert session.scalar(select(func.count()).select_from(Transaction)) == 2
        assert session.scalar(select(func.count()).select_from(HomeschoolAttendance)) == 1


def test_parent_today_rejects_unknown_section(tmp_path: Path, monkeypatch) -> None:
    _seed(tmp_path, monkeypatch)
    with TestClient(app) as client:
        _login(client)
        response = client.get("/chore-api/parent/today?section=recipes")
    assert response.status_code == 422
