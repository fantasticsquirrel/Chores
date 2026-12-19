from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event as sqlalchemy_event, insert, select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import User
from app.models.calendar import CalendarEvent, CalendarEventParticipant
from app.services.calendar.access import CalendarError, actor_member, sync_household_members
from app.services.calendar.read_bounded_range import (
    open_sqlite_read_snapshot,
    plan_bounded_range,
    should_open_bounded_snapshot,
)
from app.services.calendar.read import read_authorized_range
from app.services.calendar import read_projection, read_range as read_range_module
from app.services.calendar.read_range_support import (
    cursor_fingerprint,
    encode_range_cursor,
)
from app.models.enums import UserRole
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def page_window_store(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv(
        "DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-page-window.sqlite'}"
    )
    monkeypatch.setenv("SECRET_KEY", "w" * 32)
    get_settings.cache_clear()
    settings = get_settings()
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Page window home", timezone="UTC"
        )
        owner = session.scalar(select(User).where(User.id == household.owner_user_id))
        assert owner is not None
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        sync_household_members(session, household_id=household.id)
        session.commit()
        member_id = actor_member(session, owner).id
        owner_id = owner.id
        household_id = household.id
    return factory, owner_id, household_id, member_id


def _seed_ordered_events(
    factory,
    *,
    household_id: int,
    member_id: str,
    range_start: datetime,
    count: int,
) -> None:
    events = []
    participants = []
    for index in range(count):
        event_id = f"00000000-0000-0000-{index // 10_000:04d}-{index:012d}"
        start = range_start + timedelta(minutes=30 * index)
        end = start + timedelta(minutes=20)
        events.append(
            {
                "id": event_id,
                "household_id": household_id,
                "created_by_member_id": member_id,
                "organizer_member_id": member_id,
                "scope": "family",
                "title": f"Page event {index:04d}",
                "status": "confirmed",
                "busy_mode": "busy",
                "all_day": False,
                "start_local": start.replace(tzinfo=None).isoformat(timespec="minutes"),
                "end_local": end.replace(tzinfo=None).isoformat(timespec="minutes"),
                "timezone": "UTC",
                "start_utc": start,
                "end_utc": end,
                "tags_json": "[]",
                "reminder_rules_json": "[]",
                "screen_mode": "hidden",
                "version": (index % 7) + 1,
            }
        )
        participants.append(
            {
                "event_id": event_id,
                "member_id": member_id,
                "household_id": household_id,
                "role": "required",
                "response": "going",
            }
        )
    with factory() as session:
        session.execute(insert(CalendarEvent), events)
        session.execute(insert(CalendarEventParticipant), participants)
        session.commit()


def _read_all_pages(factory, owner_id: int, bounds: dict[str, object]):
    pages = []
    cursor = None
    while True:
        with factory() as session:
            owner = session.get(User, owner_id)
            assert owner is not None
            page = read_authorized_range(
                session,
                identity=owner,
                cursor=cursor,
                **bounds,
            )
        pages.append(page)
        cursor = page["next_cursor"]
        if cursor is None:
            return pages


def _one_off(
    session,
    *,
    owner: User,
    start: datetime,
    title: str,
    event_id: str | None = None,
    duration: timedelta = timedelta(minutes=20),
    creator: User | None = None,
    participant_id: str | None = None,
    scope: str = "family",
) -> CalendarEvent:
    creator = creator or owner
    creator_member = actor_member(session, creator)
    participant_id = participant_id or actor_member(session, owner).id
    row = CalendarEvent(
        id=event_id,
        household_id=owner.household_id,
        created_by_member_id=creator_member.id,
        organizer_member_id=creator_member.id,
        scope=scope,
        title=title,
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local=start.replace(tzinfo=None).isoformat(timespec="minutes"),
        end_local=(start + duration).replace(tzinfo=None).isoformat(timespec="minutes"),
        timezone="UTC",
        start_utc=start,
        end_utc=start + duration,
        tags_json="[]",
        reminder_rules_json="[]",
        screen_mode="hidden",
    )
    session.add(row)
    session.flush()
    session.add(
        CalendarEventParticipant(
            event_id=row.id,
            household_id=owner.household_id,
            member_id=participant_id,
            role="required",
            response="going",
        )
    )
    return row


def _second_parent(session, owner: User) -> User:
    parent = User(
        household_id=owner.household_id,
        email="page-window-parent@example.test",
        password_hash="unused",
        role=UserRole.PARENT,
    )
    session.add(parent)
    session.flush()
    sync_household_members(session, household_id=owner.household_id)
    return parent


def _default_fingerprint(
    owner: User, range_start: datetime, range_end: datetime
) -> str:
    return cursor_fingerprint(
        identity=owner,
        range_start=range_start,
        range_end=range_end,
        filters={
            "people": [],
            "resources": [],
            "member_match": "any",
            "include_visible_to": False,
            "layers": [],
            "scopes": [],
            "tags": [],
            "statuses": [],
            "busy_modes": [],
            "conflict": None,
            "location": None,
            "homeschool_only": False,
            "query": None,
        },
    )


def _empty_relation_projection_reads(statements: list[str]) -> set[str]:
    prefixes = {
        "exceptions": "SELECT calendar_recurrence_exceptions.event_id",
        "reservations": "SELECT calendar_event_resources.event_id",
        "transport": "SELECT calendar_event_transport_legs.id",
    }
    return {
        relation
        for relation, prefix in prefixes.items()
        if any(statement.lstrip().startswith(prefix) for statement in statements)
    }


def _authoritative_projection_reads(statements: list[str]) -> set[str]:
    prefixes = {
        "participants": "SELECT calendar_event_participants.event_id",
        "responses": "SELECT calendar_event_occurrence_responses.event_id",
        "grants": "SELECT calendar_event_grants.event_id",
    }
    return {
        relation
        for relation, prefix in prefixes.items()
        if any(statement.lstrip().startswith(prefix) for statement in statements)
    }


def _relation_presence_scan_counts(statements: list[str]) -> dict[str, int]:
    normalized = [" ".join(statement.casefold().split()) for statement in statements]
    tables = {
        "exceptions": "calendar_recurrence_exceptions",
        "reservations": "calendar_event_resources",
        "transport": "calendar_event_transport_legs",
    }
    return {
        relation: sum(
            statement.count(f"exists (select 1 from {table}")
            for statement in normalized
        )
        for relation, table in tables.items()
    }


def test_bounded_snapshot_preflight_caps_its_cheap_count(page_window_store) -> None:
    factory, _owner_id, household_id, member_id = page_window_store
    range_start = datetime(2042, 12, 1, tzinfo=UTC)
    _seed_ordered_events(
        factory,
        household_id=household_id,
        member_id=member_id,
        range_start=range_start,
        count=4,
    )
    captured: list[tuple[str, object]] = []

    def capture(_conn, _cursor, statement, params, _context, _many):
        captured.append((statement, params))

    sqlalchemy_event.listen(factory.kw["bind"], "before_cursor_execute", capture)
    try:
        with factory() as session:
            assert should_open_bounded_snapshot(
                session,
                household_id=household_id,
                range_start=range_start,
                range_end=range_start + timedelta(days=1),
                include_deleted=False,
                include_cancelled=False,
                limit=1,
            )
    finally:
        sqlalchemy_event.remove(factory.kw["bind"], "before_cursor_execute", capture)

    assert len(captured) == 1
    statement, params = captured[0]
    assert "LIMIT" in statement.upper()
    assert 3 in params


def test_closed_snapshot_proof_cannot_omit_projection_reads(
    page_window_store,
) -> None:
    factory, _owner_id, household_id, member_id = page_window_store
    range_start = datetime(2042, 12, 2, tzinfo=UTC)
    range_end = range_start + timedelta(days=1)
    _seed_ordered_events(
        factory,
        household_id=household_id,
        member_id=member_id,
        range_start=range_start,
        count=4,
    )
    statements: list[str] = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement)

    with factory() as session:
        snapshot = open_sqlite_read_snapshot(session)
        assert snapshot is not None
        plan = plan_bounded_range(
            session,
            household_id=household_id,
            range_start=range_start,
            range_end=range_end,
            include_deleted=False,
            include_cancelled=False,
            cursor_key=None,
            limit=1,
            snapshot=snapshot,
        )
        assert plan is not None and plan.empty_relations_proof is not None
        session.rollback()

        sqlalchemy_event.listen(factory.kw["bind"], "before_cursor_execute", capture)
        try:
            projection = read_projection.load_range_read_projection(
                session,
                household_id=household_id,
                range_start=range_start,
                range_end=range_end,
                selection_range_start=plan.range_start,
                selection_range_end=plan.range_end,
                empty_relations_proof=plan.empty_relations_proof,
                include_grants=True,
                limit=10001,
            )
        finally:
            sqlalchemy_event.remove(
                factory.kw["bind"], "before_cursor_execute", capture
            )

    assert len(projection.root_event_ids) == 2
    assert _empty_relation_projection_reads(statements) == {
        "exceptions",
        "reservations",
        "transport",
    }


def test_bounded_plan_without_current_snapshot_rechecks_relations(
    page_window_store,
) -> None:
    factory, _owner_id, household_id, member_id = page_window_store
    range_start = datetime(2042, 12, 2, tzinfo=UTC)
    _seed_ordered_events(
        factory,
        household_id=household_id,
        member_id=member_id,
        range_start=range_start,
        count=4,
    )
    statements: list[str] = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement)

    sqlalchemy_event.listen(factory.kw["bind"], "before_cursor_execute", capture)
    try:
        with factory() as session:
            plan = plan_bounded_range(
                session,
                household_id=household_id,
                range_start=range_start,
                range_end=range_start + timedelta(days=1),
                include_deleted=False,
                include_cancelled=False,
                cursor_key=None,
                limit=1,
            )
    finally:
        sqlalchemy_event.remove(factory.kw["bind"], "before_cursor_execute", capture)

    assert plan is not None
    assert plan.empty_relations_proof is None
    assert _relation_presence_scan_counts(statements) == {
        "exceptions": 2,
        "reservations": 2,
        "transport": 2,
    }


def test_revoked_calendar_access_still_denies_dense_range(page_window_store) -> None:
    factory, owner_id, household_id, member_id = page_window_store
    range_start = datetime(2042, 12, 3, tzinfo=UTC)
    _seed_ordered_events(
        factory,
        household_id=household_id,
        member_id=member_id,
        range_start=range_start,
        count=4,
    )
    with factory() as session:
        ModuleService().set_household_access(
            session,
            household_id=household_id,
            module_key="calendar",
            enabled=False,
        )
        session.commit()
        owner = session.get(User, owner_id)
        assert owner is not None
        with pytest.raises(CalendarError) as raised:
            read_authorized_range(
                session,
                identity=owner,
                range_start=range_start,
                range_end=range_start + timedelta(days=1),
                limit=1,
            )

    assert raised.value.code == "forbidden"


def test_all_four_cursor_pages_materialize_only_their_physical_window(
    page_window_store, monkeypatch
) -> None:
    factory, owner_id, household_id, member_id = page_window_store
    range_start = datetime(2043, 1, 1, tzinfo=UTC)
    range_end = range_start + timedelta(days=42)
    _seed_ordered_events(
        factory,
        household_id=household_id,
        member_id=member_id,
        range_start=range_start,
        count=2_000,
    )

    projected_per_page: list[int] = []
    current_count = 0
    original_projection = read_projection._event_from_row

    def counted_projection(row):
        nonlocal current_count
        current_count += 1
        return original_projection(row)

    monkeypatch.setattr(read_projection, "_event_from_row", counted_projection)
    statements: list[str] = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement)

    sqlalchemy_event.listen(factory.kw["bind"], "before_cursor_execute", capture)
    try:
        bounded_pages = []
        selects_per_page = []
        relation_reads_per_page = []
        authoritative_reads_per_page = []
        relation_presence_scans_per_page = []
        cursor = None
        for _ in range(4):
            current_count = 0
            statements_before = len(statements)
            with factory() as session:
                owner = session.get(User, owner_id)
                assert owner is not None
                page = read_authorized_range(
                    session,
                    identity=owner,
                    range_start=range_start,
                    range_end=range_end,
                    cursor=cursor,
                    limit=500,
                )
            bounded_pages.append(page)
            projected_per_page.append(current_count)
            page_statements = statements[statements_before:]
            selects_per_page.append(
                sum(
                    statement.lstrip().upper().startswith("SELECT")
                    for statement in page_statements
                )
            )
            relation_reads_per_page.append(
                _empty_relation_projection_reads(page_statements)
            )
            authoritative_reads_per_page.append(
                _authoritative_projection_reads(page_statements)
            )
            relation_presence_scans_per_page.append(
                _relation_presence_scan_counts(page_statements)
            )
            cursor = page["next_cursor"]
    finally:
        sqlalchemy_event.remove(factory.kw["bind"], "before_cursor_execute", capture)

    monkeypatch.setattr(
        read_range_module, "plan_bounded_range", lambda *args, **kwargs: None
    )
    full_pages = _read_all_pages(
        factory,
        owner_id,
        {
            "range_start": range_start,
            "range_end": range_end,
            "limit": 500,
        },
    )

    assert bounded_pages == full_pages
    assert len(bounded_pages) == 4
    assert projected_per_page == [501, 501, 501, 500]
    rows = [row for page in bounded_pages for row in page["occurrences"]]
    assert len(rows) == 2_000
    assert len({row["event_id"] for row in rows}) == 2_000
    assert [row["event_version"] for row in rows] == [
        (index % 7) + 1 for index in range(2_000)
    ]
    assert not any(row["has_conflict"] for row in rows)
    assert [page["next_cursor"] for page in bounded_pages] == [
        page["next_cursor"] for page in full_pages
    ]
    assert not any(
        statement.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))
        for statement in statements
    )
    assert relation_reads_per_page == [set(), set(), set(), set()]
    assert authoritative_reads_per_page == [
        {"participants", "responses", "grants"},
        {"participants", "responses", "grants"},
        {"participants", "responses", "grants"},
        {"participants", "responses", "grants"},
    ]
    assert relation_presence_scans_per_page == [
        {"exceptions": 1, "reservations": 1, "transport": 1},
        {"exceptions": 1, "reservations": 1, "transport": 1},
        {"exceptions": 1, "reservations": 1, "transport": 1},
        {"exceptions": 1, "reservations": 1, "transport": 1},
    ]
    assert selects_per_page == [15, 15, 15, 15]


def test_later_page_conflicts_use_prior_and_future_hidden_context(
    page_window_store, monkeypatch
) -> None:
    factory, owner_id, _household_id, _member_id = page_window_store
    range_start = datetime(2044, 2, 1, 9, tzinfo=UTC)
    range_end = range_start + timedelta(hours=4)
    with factory() as session:
        owner = session.get(User, owner_id)
        assert owner is not None
        second_parent = _second_parent(session, owner)
        owner_member = actor_member(session, owner)
        carried_hidden = _one_off(
            session,
            owner=owner,
            creator=second_parent,
            participant_id=owner_member.id,
            scope="personal",
            start=range_start - timedelta(hours=2),
            duration=timedelta(hours=3, minutes=15),
            title="Hidden pre-range carry",
        )
        previous = _one_off(
            session,
            owner=owner,
            start=range_start,
            duration=timedelta(hours=1, minutes=30),
            title="Previous page crossing",
        )
        target = _one_off(
            session,
            owner=owner,
            start=range_start + timedelta(hours=1),
            duration=timedelta(hours=1),
            title="Current target",
        )
        future_hidden = _one_off(
            session,
            owner=owner,
            creator=second_parent,
            participant_id=owner_member.id,
            scope="personal",
            start=range_start + timedelta(hours=1, minutes=30),
            duration=timedelta(minutes=45),
            title="Hidden future source",
        )
        final = _one_off(
            session,
            owner=owner,
            start=range_start + timedelta(hours=1, minutes=45),
            title="Terminal visible",
        )
        session.commit()

        bounds = {
            "identity": owner,
            "range_start": range_start,
            "range_end": range_end,
            "limit": 1,
        }
        first = read_authorized_range(session, **bounds)
        second = read_authorized_range(
            session, cursor=first["next_cursor"], **bounds
        )
        third = read_authorized_range(
            session, cursor=second["next_cursor"], **bounds
        )

        with monkeypatch.context() as patch:
            patch.setattr(
                read_range_module,
                "plan_bounded_range",
                lambda *args, **kwargs: None,
            )
            reference = read_authorized_range(
                session, cursor=first["next_cursor"], **bounds
            )

    assert second == reference
    assert [row["event_id"] for row in first["occurrences"]] == [previous.id]
    assert [row["event_id"] for row in second["occurrences"]] == [target.id]
    assert second["occurrences"][0]["has_conflict"] is True
    assert [row["event_id"] for row in third["occurrences"]] == [final.id]
    rendered = repr(first["occurrences"] + second["occurrences"] + third["occurrences"])
    assert carried_hidden.id not in rendered
    assert future_hidden.id not in rendered
    assert "Hidden pre-range carry" not in rendered
    assert "Hidden future source" not in rendered


def test_equal_start_cursor_uses_event_and_occurrence_key_equality(
    page_window_store, monkeypatch
) -> None:
    factory, owner_id, _household_id, _member_id = page_window_store
    range_start = datetime(2045, 3, 1, 9, tzinfo=UTC)
    range_end = range_start + timedelta(hours=4)
    tied_start = range_start + timedelta(hours=1)
    ids = [
        "10000000-0000-0000-0000-000000000001",
        "10000000-0000-0000-0000-000000000002",
        "10000000-0000-0000-0000-000000000003",
    ]
    with factory() as session:
        owner = session.get(User, owner_id)
        assert owner is not None
        tied = [
            _one_off(
                session,
                owner=owner,
                event_id=event_id,
                start=tied_start,
                duration=timedelta(hours=1),
                title=f"Tie {index}",
            )
            for index, event_id in enumerate(ids)
        ]
        _one_off(
            session,
            owner=owner,
            start=tied_start + timedelta(hours=2),
            title="Later event",
        )
        session.commit()

        fingerprint = _default_fingerprint(owner, range_start, range_end)
        before_same_event = encode_range_cursor(
            (tied_start, ids[0], "0000"), fingerprint
        )
        after_same_event = encode_range_cursor(
            (tied_start, ids[0], "zzzz"), fingerprint
        )
        bounds = {
            "identity": owner,
            "range_start": range_start,
            "range_end": range_end,
            "limit": 1,
        }
        includes_equal = read_authorized_range(
            session, cursor=before_same_event, **bounds
        )
        excludes_equal = read_authorized_range(
            session, cursor=after_same_event, **bounds
        )
        with monkeypatch.context() as patch:
            patch.setattr(
                read_range_module,
                "plan_bounded_range",
                lambda *args, **kwargs: None,
            )
            full_includes_equal = read_authorized_range(
                session, cursor=before_same_event, **bounds
            )
            full_excludes_equal = read_authorized_range(
                session, cursor=after_same_event, **bounds
            )

    assert includes_equal == full_includes_equal
    assert excludes_equal == full_excludes_equal
    assert includes_equal["occurrences"][0]["event_id"] == tied[0].id
    assert excludes_equal["occurrences"][0]["event_id"] == tied[1].id
    assert includes_equal["occurrences"][0]["has_conflict"] is True
    assert excludes_equal["occurrences"][0]["has_conflict"] is True


def test_sparse_query_retries_the_complete_original_window(
    page_window_store, monkeypatch
) -> None:
    factory, owner_id, _household_id, _member_id = page_window_store
    range_start = datetime(2046, 4, 1, tzinfo=UTC)
    range_end = range_start + timedelta(days=1)
    with factory() as session:
        owner = session.get(User, owner_id)
        assert owner is not None
        for index in range(12):
            _one_off(
                session,
                owner=owner,
                start=range_start + timedelta(hours=index),
                title=(
                    f"Needle match {index}"
                    if index in {0, 7, 11}
                    else f"Ordinary event {index}"
                ),
            )
        session.commit()

        selections: list[tuple[datetime | None, datetime | None]] = []
        proofs = []
        original_loader = read_range_module.load_range_read_projection

        def observed_loader(*args, **kwargs):
            selections.append(
                (
                    kwargs.get("selection_range_start"),
                    kwargs.get("selection_range_end"),
                )
            )
            proofs.append(kwargs.get("empty_relations_proof"))
            return original_loader(*args, **kwargs)

        monkeypatch.setattr(
            read_range_module, "load_range_read_projection", observed_loader
        )
        result = read_authorized_range(
            session,
            identity=owner,
            range_start=range_start,
            range_end=range_end,
            query="needle",
            limit=2,
        )

    assert [row["title"] for row in result["occurrences"]] == [
        "Needle match 0",
        "Needle match 7",
    ]
    assert result["next_cursor"] is not None
    assert len(selections) == 2
    assert selections[0][0] == range_start
    assert selections[0][1] < range_end
    assert selections[1] == (range_start, range_end)
    assert proofs[0] is not None
    assert proofs[1] is None


def test_stale_cursor_and_terminal_range_end_match_full_path(
    page_window_store, monkeypatch
) -> None:
    factory, owner_id, _household_id, _member_id = page_window_store
    range_start = datetime(2047, 5, 1, tzinfo=UTC)
    range_end = range_start + timedelta(hours=8)
    with factory() as session:
        owner = session.get(User, owner_id)
        assert owner is not None
        events = [
            _one_off(
                session,
                owner=owner,
                start=range_start + timedelta(hours=index),
                title=f"Stale event {index}",
            )
            for index in range(4)
        ]
        terminal = _one_off(
            session,
            owner=owner,
            start=range_end - timedelta(minutes=10),
            duration=timedelta(minutes=20),
            title="Clipped terminal event",
        )
        session.commit()
        bounds = {
            "identity": owner,
            "range_start": range_start,
            "range_end": range_end,
            "limit": 2,
        }
        first = read_authorized_range(session, **bounds)
        assert first["next_cursor"] is not None
        events[1].deleted_at = datetime.now(UTC)
        session.commit()

        stale_page = read_authorized_range(
            session, cursor=first["next_cursor"], **bounds
        )
        terminal_page = read_authorized_range(
            session, cursor=stale_page["next_cursor"], **bounds
        )
        with monkeypatch.context() as patch:
            patch.setattr(
                read_range_module,
                "plan_bounded_range",
                lambda *args, **kwargs: None,
            )
            full_stale_page = read_authorized_range(
                session, cursor=first["next_cursor"], **bounds
            )
            full_terminal_page = read_authorized_range(
                session, cursor=stale_page["next_cursor"], **bounds
            )

    assert stale_page == full_stale_page
    assert terminal_page == full_terminal_page
    assert [row["event_id"] for row in stale_page["occurrences"]] == [
        events[2].id,
        events[3].id,
    ]
    assert [row["event_id"] for row in terminal_page["occurrences"]] == [
        terminal.id
    ]
    assert terminal_page["next_cursor"] is None
