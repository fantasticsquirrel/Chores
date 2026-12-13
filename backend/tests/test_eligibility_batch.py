from datetime import date, timedelta

import pytest
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import (
    Child,
    Chore,
    ChoreAllowedChild,
    ChoreRotationMember,
    ChoreRotationState,
    CompletionRecord,
    Household,
    Submission,
    SubmissionItem,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    CompletionStatus,
    ScheduleMode,
    SubmissionStatus,
)
from app.services.chores.eligibility import eligible_chores_for_child
from household_fixtures import household_with_owner
from sqlalchemy import event

TODAY = date(2026, 12, 13)


@pytest.fixture
def family(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'eligibility.db'}")
    settings = get_settings()
    initialize_database(settings)
    with get_session_factory(settings.database_url)() as session:
        home = household_with_owner(session, name="Test")
        children = [Child(household_id=home.id, name=name) for name in ("Ada", "Lee")]
        session.add_all(children)
        session.flush()
        yield session, *children


def chore(session, kid, name, **overrides):
    values = {
        "household_id": kid.household_id,
        "name": name,
        "reward_cents": 50,
        "start_date": TODAY - timedelta(days=7),
        "schedule_mode": ScheduleMode.NONE,
        "completion_mode": CompletionMode.PER_CHILD,
        "assignment_mode": AssignmentMode.STATIC,
    }
    task = Chore(**(values | overrides))
    session.add(task)
    session.flush()
    return task


def submit(session, kid, task, day=TODAY):
    record = Submission(
        household_id=kid.household_id,
        child_id=kid.id,
        for_date=day,
        status=SubmissionStatus.PENDING,
    )
    session.add(record)
    session.flush()
    session.add(
        SubmissionItem(
            submission_id=record.id, chore_id=task.id, status=SubmissionStatus.PENDING
        )
    )


def approve(session, kid, task, day=TODAY):
    session.add(
        CompletionRecord(
            household_id=kid.household_id,
            child_id=kid.id,
            chore_id=task.id,
            date=day,
            status=CompletionStatus.APPROVED,
        )
    )


def read(session, kid, budget):
    session.flush()
    statements = []
    engine = session.get_bind()

    def count(conn, cursor, statement, *args):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", count)
    try:
        rows = eligible_chores_for_child(session, kid, TODAY)
    finally:
        event.remove(engine, "before_cursor_execute", count)
    assert len(statements) <= budget
    return {row.name: row.occurrence_date for row in rows}


@pytest.mark.parametrize("size", [15, 150])
def test_two_reads_for_ordinary_chores_regardless_of_count(family, size):
    session, ada, lee = family
    tasks = [chore(session, ada, str(i)) for i in range(size)]
    session.add(ChoreAllowedChild(chore_id=tasks[0].id, child_id=lee.id))
    session.add(ChoreAllowedChild(chore_id=tasks[1].id, child_id=ada.id))
    submit(session, lee, tasks[2])
    approve(session, lee, tasks[3])
    approve(session, ada, tasks[4])
    submit(session, ada, tasks[5])
    submit(session, ada, tasks[6], TODAY - timedelta(days=1))
    tasks[7].completion_mode = CompletionMode.SHARED
    tasks[8].completion_mode = CompletionMode.SHARED
    approve(session, lee, tasks[7])
    submit(session, lee, tasks[8])
    foreign = household_with_owner(session, name="Other")
    chore(session, ada, "foreign", household_id=foreign.id)
    chore(
        session,
        ada,
        "personal",
        owner_user_id=session.get(Household, ada.household_id).owner_user_id,
    )
    assert list(read(session, ada, 2)) == [
        str(i) for i in range(size) if i not in {0, 4, 5, 7, 8}
    ]
    assert list(read(session, lee, 2)) == [
        str(i) for i in range(size) if i not in {1, 2, 3, 7, 8}
    ]


def test_pending_occurrences_and_rotation_share_the_batch(family):
    session, ada, lee = family
    yesterday = TODAY - timedelta(days=1)
    cooldown = {"schedule_mode": ScheduleMode.AFTER_COMPLETION, "schedule_interval": 2}
    for i in range(8):
        task = chore(
            session,
            ada,
            f"shared-{i}",
            completion_mode=CompletionMode.SHARED,
            **cooldown,
        )
        approve(session, lee, task, TODAY - timedelta(days=3))
        submit(session, lee, task, yesterday)
    available = chore(session, ada, "new occurrence", **cooldown)
    approve(session, ada, available, TODAY - timedelta(days=3))
    approve(session, lee, available, TODAY)
    submit(session, ada, available, TODAY - timedelta(days=4))
    chore(session, ada, "expired", timeout_days=1, **cooldown)
    for mode in (ScheduleMode.EVERY, ScheduleMode.NONE, ScheduleMode.ONCE):
        task = chore(
            session,
            ada,
            mode.value,
            assignment_mode=AssignmentMode.ROTATING,
            schedule_mode=mode,
            schedule_interval=1,
            start_date=TODAY
            if mode == ScheduleMode.ONCE
            else TODAY - timedelta(days=7),
        )
        for position, kid in enumerate((ada, lee)):
            session.add(
                ChoreRotationMember(
                    chore_id=task.id, child_id=kid.id, position=position
                )
            )
        session.add(ChoreRotationState(chore_id=task.id, current_position=1))
    assert read(session, ada, 4) == {"new occurrence": yesterday, "ONCE": TODAY}
    assert read(session, lee, 4) == {"EVERY": TODAY, "NONE": TODAY}
