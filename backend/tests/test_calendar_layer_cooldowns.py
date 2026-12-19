from __future__ import annotations

from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import event

from household_fixtures import household_with_owner

from app.config import Settings
from app.db import get_engine, get_session_factory, initialize_database
from app.models.chores import (
    Chore,
    ChoreRotationMember,
    ChoreRotationState,
    CompletionRecord,
    ParentChoreCompletion,
    Submission,
    SubmissionItem,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    CompletionStatus,
    ScheduleMode,
    ScheduleUnit,
    SubmissionStatus,
    UserRole,
)
from app.models.identity import Child, User
from app.services.calendar.layers_chores import chore_counts_for_display, project_chores


def _settings(path: Path) -> Settings:
    return Settings(
        app_env="test",
        database_url=f"sqlite:///{path}",
        secret_key="a" * 32,
        log_level="INFO",
        session_cookie_secure=False,
    )


@pytest.fixture
def cooldown_db(tmp_path: Path):
    settings = _settings(tmp_path / "calendar-cooldowns.db")
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)
    with factory() as session:
        home = household_with_owner(session, name="Home", timezone="UTC")
        foreign = household_with_owner(session, name="Foreign", timezone="UTC")
        owner = session.get(User, home.owner_user_id)
        assert owner is not None
        owner.role = UserRole.PARENT_ADMIN
        other_parent = User(
            household_id=home.id,
            email="other-parent@calendar.test",
            password_hash="hash",
            role=UserRole.PARENT,
            active=True,
        )
        child_a = Child(household_id=home.id, name="A", active=True)
        child_b = Child(household_id=home.id, name="B", active=True)
        foreign_child = Child(household_id=foreign.id, name="Foreign", active=True)
        session.add_all([other_parent, child_a, child_b, foreign_child])
        session.commit()
        yield {
            "settings": settings,
            "factory": factory,
            "home": home.id,
            "foreign": foreign.id,
            "owner": owner.id,
            "other_parent": other_parent.id,
            "child_a": child_a.id,
            "child_b": child_b.id,
            "foreign_child": foreign_child.id,
        }


def _cooldown(session, db, name: str, **overrides) -> Chore:
    values = {
        "household_id": db["home"],
        "name": name,
        "reward_cents": 100,
        "start_date": date(2026, 1, 1),
        "schedule_mode": ScheduleMode.AFTER_COMPLETION,
        "schedule_interval": 2,
        "schedule_unit": ScheduleUnit.DAY,
        "completion_mode": CompletionMode.PER_CHILD,
        "assignment_mode": AssignmentMode.STATIC,
    }
    chore = Chore(**(values | overrides))
    session.add(chore)
    session.flush()
    return chore


def _approve(session, db, chore: Chore, child_id: int, day: date, **overrides) -> None:
    session.add(
        CompletionRecord(
            household_id=overrides.get("household_id", db["home"]),
            child_id=child_id,
            chore_id=chore.id,
            date=day,
            status=overrides.get("status", CompletionStatus.APPROVED),
        )
    )


def _pending(session, db, chore: Chore, child_id: int, day: date) -> None:
    submission = Submission(
        household_id=db["home"],
        child_id=child_id,
        for_date=day,
        status=SubmissionStatus.PENDING,
    )
    session.add(submission)
    session.flush()
    session.add(
        SubmissionItem(
            submission_id=submission.id,
            chore_id=chore.id,
            status=SubmissionStatus.PENDING,
        )
    )


def _project(session, db, **overrides):
    values = {
        "household_id": db["home"],
        "start": date(2026, 1, 7),
        "end": date(2026, 1, 12),
        "child_ids": {db["child_a"], db["child_b"]},
        "format_child_member_id": lambda value: f"child:{value}",
        "format_user_member_id": lambda value: f"user:{value}",
        "viewer_user_id": db["owner"],
        "viewer_child_id": None,
        "include_parent_tasks": True,
        "include_completed": False,
        "limit": 500,
    }
    return project_chores(session, **(values | overrides))[0]


def test_child_cooldown_due_midwindow_and_completed_history_are_each_shown_once(
    cooldown_db,
) -> None:
    with cooldown_db["factory"]() as session:
        chore = _cooldown(session, cooldown_db, "Water plants")
        _approve(session, cooldown_db, chore, cooldown_db["child_a"], date(2026, 1, 6))
        session.commit()

        assigned = _project(
            session,
            cooldown_db,
            child_ids={cooldown_db["child_a"]},
        )
        history = _project(
            session,
            cooldown_db,
            start=date(2026, 1, 5),
            end=date(2026, 1, 10),
            child_ids={cooldown_db["child_a"]},
            include_completed=True,
        )

    assert [(item.date, item.status) for item in assigned] == [
        (date(2026, 1, 8), "assigned")
    ]
    assert [(item.date, item.status) for item in history] == [
        (date(2026, 1, 6), "completed"),
        (date(2026, 1, 8), "assigned"),
    ]


def test_cooldown_without_prior_completion_and_half_open_expiry_boundaries(
    cooldown_db,
) -> None:
    with cooldown_db["factory"]() as session:
        _cooldown(
            session,
            cooldown_db,
            "Starts at boundary",
            start_date=date(2026, 1, 7),
        )
        _cooldown(
            session,
            cooldown_db,
            "Ends at boundary",
            start_date=date(2026, 1, 12),
        )
        _cooldown(
            session,
            cooldown_db,
            "Expired before due",
            start_date=date(2026, 1, 8),
            expires_at=date(2026, 1, 7),
        )
        _cooldown(
            session,
            cooldown_db,
            "Expires on due",
            start_date=date(2026, 1, 9),
            expires_at=date(2026, 1, 9),
        )
        session.commit()
        items = _project(
            session,
            cooldown_db,
            child_ids={cooldown_db["child_a"]},
        )

    assert [(item.title, item.date) for item in items] == [
        ("Starts at boundary", date(2026, 1, 7)),
        ("Expires on due", date(2026, 1, 9)),
    ]


def test_per_child_latest_is_approved_and_scoped_to_child_and_household(cooldown_db) -> None:
    with cooldown_db["factory"]() as session:
        chore = _cooldown(session, cooldown_db, "Scoped cooldown")
        _approve(session, cooldown_db, chore, cooldown_db["child_a"], date(2026, 1, 6))
        _approve(session, cooldown_db, chore, cooldown_db["child_b"], date(2026, 1, 8))
        _approve(
            session,
            cooldown_db,
            chore,
            cooldown_db["child_a"],
            date(2026, 1, 9),
            household_id=cooldown_db["foreign"],
        )
        _approve(
            session,
            cooldown_db,
            chore,
            cooldown_db["child_a"],
            date(2026, 1, 10),
            status=CompletionStatus.REJECTED,
        )
        session.commit()
        items = _project(session, cooldown_db)

    assert [(item.date, item.member_ids) for item in items] == [
        (date(2026, 1, 8), [f"child:{cooldown_db['child_a']}"]),
        (date(2026, 1, 10), [f"child:{cooldown_db['child_b']}"]),
    ]


def test_shared_cooldown_uses_household_latest_and_preserves_pending_state(cooldown_db) -> None:
    with cooldown_db["factory"]() as session:
        chore = _cooldown(
            session,
            cooldown_db,
            "Shared cooldown",
            completion_mode=CompletionMode.SHARED,
        )
        _approve(session, cooldown_db, chore, cooldown_db["child_b"], date(2026, 1, 6))
        _pending(session, cooldown_db, chore, cooldown_db["child_b"], date(2026, 1, 9))
        session.commit()
        items = _project(session, cooldown_db)

    assert len(items) == 1
    assert items[0].date == date(2026, 1, 8)
    assert items[0].status == "awaiting_review"
    assert items[0].member_ids == [
        f"child:{cooldown_db['child_a']}",
        f"child:{cooldown_db['child_b']}",
    ]


def test_parent_cooldown_uses_only_owner_latest_and_keeps_actual_history(cooldown_db) -> None:
    with cooldown_db["factory"]() as session:
        own = _cooldown(
            session,
            cooldown_db,
            "Own parent cooldown",
            owner_user_id=cooldown_db["owner"],
            reward_cents=0,
        )
        _cooldown(
            session,
            cooldown_db,
            "Other parent cooldown",
            owner_user_id=cooldown_db["other_parent"],
            reward_cents=0,
        )
        batched = [
            _cooldown(
                session,
                cooldown_db,
                f"Batched parent cooldown {index}",
                owner_user_id=cooldown_db["owner"],
                reward_cents=0,
            )
            for index in range(12)
        ]
        session.add_all(
            [
                ParentChoreCompletion(
                    household_id=cooldown_db["home"],
                    chore_id=own.id,
                    user_id=cooldown_db["owner"],
                    date=date(2026, 1, 6),
                ),
                ParentChoreCompletion(
                    household_id=cooldown_db["home"],
                    chore_id=own.id,
                    user_id=cooldown_db["other_parent"],
                    date=date(2026, 1, 9),
                ),
                ParentChoreCompletion(
                    household_id=cooldown_db["foreign"],
                    chore_id=own.id,
                    user_id=cooldown_db["owner"],
                    date=date(2026, 1, 10),
                ),
                *[
                    ParentChoreCompletion(
                        household_id=cooldown_db["home"],
                        chore_id=chore.id,
                        user_id=cooldown_db["owner"],
                        date=date(2026, 1, 6),
                    )
                    for chore in batched
                ],
            ]
        )
        session.commit()
        statements: list[str] = []

        def capture(_connection, _cursor, statement, _parameters, _context, _many):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        engine = session.get_bind()
        event.listen(engine, "before_cursor_execute", capture)
        try:
            items = _project(
                session,
                cooldown_db,
                start=date(2026, 1, 5),
                end=date(2026, 1, 10),
                child_ids=set(),
                include_completed=True,
            )
        finally:
            event.remove(engine, "before_cursor_execute", capture)

    own_items = [item for item in items if item.title == "Own parent cooldown"]
    assert [(item.title, item.date, item.status) for item in own_items] == [
        ("Own parent cooldown", date(2026, 1, 6), "completed"),
        ("Own parent cooldown", date(2026, 1, 8), "assigned"),
    ]
    assert len(items) == 26
    assert len(statements) <= 10
    assert all(item.member_ids == [f"user:{cooldown_db['owner']}"] for item in items)


def test_rotating_cooldown_keeps_assignment_and_child_view_private(cooldown_db) -> None:
    with cooldown_db["factory"]() as session:
        chore = _cooldown(
            session,
            cooldown_db,
            "Rotating cooldown",
            assignment_mode=AssignmentMode.ROTATING,
        )
        session.add_all(
            [
                ChoreRotationMember(
                    chore_id=chore.id,
                    child_id=cooldown_db["child_a"],
                    position=0,
                ),
                ChoreRotationMember(
                    chore_id=chore.id,
                    child_id=cooldown_db["child_b"],
                    position=1,
                ),
                ChoreRotationState(chore_id=chore.id, current_position=1),
            ]
        )
        _approve(session, cooldown_db, chore, cooldown_db["child_b"], date(2026, 1, 6))
        session.commit()

        child_a_items = _project(
            session,
            cooldown_db,
            child_ids={cooldown_db["child_a"]},
            viewer_user_id=None,
            viewer_child_id=cooldown_db["child_a"],
            include_parent_tasks=False,
        )
        child_b_items = _project(
            session,
            cooldown_db,
            child_ids={cooldown_db["child_b"]},
            viewer_user_id=None,
            viewer_child_id=cooldown_db["child_b"],
            include_parent_tasks=False,
        )

    assert child_a_items == []
    assert [(item.date, item.member_ids) for item in child_b_items] == [
        (date(2026, 1, 8), [f"child:{cooldown_db['child_b']}"])
    ]


def test_display_aggregate_hides_content_and_projection_queries_are_bounded_and_read_only(
    cooldown_db,
) -> None:
    with cooldown_db["factory"]() as session:
        child = _cooldown(session, cooldown_db, "Private child title")
        shared = _cooldown(
            session,
            cooldown_db,
            "Private shared title",
            completion_mode=CompletionMode.SHARED,
        )
        _cooldown(
            session,
            cooldown_db,
            "Private parent title",
            owner_user_id=cooldown_db["owner"],
            reward_cents=0,
        )
        _approve(session, cooldown_db, child, cooldown_db["child_a"], date(2026, 1, 6))
        _approve(session, cooldown_db, child, cooldown_db["child_b"], date(2026, 1, 6))
        _approve(session, cooldown_db, shared, cooldown_db["child_a"], date(2026, 1, 6))
        session.commit()

    engine = get_engine(cooldown_db["settings"].database_url)
    statements: list[str] = []

    def capture(_connection, _cursor, statement, _parameters, _context, _many):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        with cooldown_db["factory"]() as session:
            before = (len(session.new), len(session.dirty), len(session.deleted))
            counts = chore_counts_for_display(
                session,
                household_id=cooldown_db["home"],
                start=date(2026, 1, 7),
                end=date(2026, 1, 12),
                allowed_child_ids={cooldown_db["child_a"], cooldown_db["child_b"]},
            )
            after = (len(session.new), len(session.dirty), len(session.deleted))
    finally:
        event.remove(engine, "before_cursor_execute", capture)

    assert [value.model_dump(mode="json") for value in counts] == [
        {"date": "2026-01-08", "count": 3}
    ]
    assert before == after == (0, 0, 0)
    assert len([sql for sql in statements if sql.lstrip().upper().startswith("SELECT")]) <= 11
    assert not any(
        sql.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))
        for sql in statements
    )
    completion_details = [
        sql.lower()
        for sql in statements
        if "from completion_records" in sql.lower() and "max(" not in sql.lower()
    ]
    assert completion_details
    assert all(
        "completion_records.date >=" in sql and "completion_records.date <" in sql
        for sql in completion_details
    )
    assert "Private" not in repr(counts)
