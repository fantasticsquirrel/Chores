"""Focused fairness and durable-progress coverage for conflict scanning."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json

from sqlalchemy import select

from app.models.calendar_alerts import CalendarReminderTrigger
from app.models.calendar_conflict_scan import CalendarConflictScanState
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification
from app.services.calendar import conflict_scan
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alerts import materialize_event_triggers
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.conflict_discovery import (
    ConflictDiscoveryIncomplete,
    ConflictOccurrence,
    ConflictPair,
)

from test_calendar_conflict_notices import calendar_session
from test_calendar_rolling_conflicts import ROLLING_PASS, _create, _write


def _state(
    household_id: int,
    *,
    now: datetime,
    next_due_at: datetime,
    timezone: str = "UTC",
    cursor: str | None = None,
) -> CalendarConflictScanState:
    clock = now.replace(tzinfo=None)
    return CalendarConflictScanState(
        household_id=household_id,
        scan_local_date=now.date(),
        timezone=timezone,
        timezone_version=conflict_scan.TIMEZONE_VERSION,
        cursor=cursor,
        failure_count=0,
        retry_at=None,
        last_failure_at=None,
        last_error_code="",
        last_completed_at=None,
        next_due_at=next_due_at.replace(tzinfo=None),
        created_at=clock,
        updated_at=clock,
    )


def _add_households(session, household_ids: range, *, timezone: str = "UTC") -> None:
    households = []
    users = []
    accesses = []
    for household_id in household_ids:
        owner_id = 10_000 + household_id
        households.append(
            Household(
                id=household_id,
                name=f"Home {household_id}",
                timezone=timezone,
                owner_user_id=owner_id,
            )
        )
        users.append(
            User(
                id=owner_id,
                household_id=household_id,
                email=f"owner-{household_id}@example.test",
                password_hash="unused",
                role=UserRole.PARENT_ADMIN,
                active=True,
                created_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )
        accesses.append(
            HouseholdModuleAccess(
                household_id=household_id,
                module_key="calendar",
                enabled=True,
            )
        )
    session.add_all(households)
    session.add_all(users)
    session.add_all(accesses)
    session.flush()


def _pair(
    label: str,
    *,
    start: datetime,
    end: datetime,
) -> ConflictPair:
    left = ConflictOccurrence(
        event_id=f"{label}-left",
        occurrence_key=f"{label}-left-key",
        start=start,
        end=end,
    )
    right = ConflictOccurrence(
        event_id=f"{label}-right",
        occurrence_key=f"{label}-right-key",
        start=start + timedelta(minutes=5),
        end=end + timedelta(minutes=5),
    )
    return ConflictPair(
        left=left,
        right=right,
        subject_id="member-one",
        overlap_start=start + timedelta(minutes=5),
        overlap_end=end,
    )


def test_due_selection_reaches_missing_state_beyond_first_500(
    calendar_session,
) -> None:
    session, _, _, _, _ = calendar_session
    now = datetime(2027, 1, 6, tzinfo=UTC)
    _add_households(session, range(2, 502))
    session.add_all(
        _state(
            household_id,
            now=now,
            next_due_at=now + timedelta(days=1),
        )
        for household_id in range(1, 501)
    )
    session.flush()

    result = conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now, limit=1
    )

    assert result == {}
    assert session.get(CalendarConflictScanState, 501) is not None
    assert session.get(CalendarConflictScanState, 500).last_completed_at is None


def test_invalid_timezone_retries_safely_without_blocking_reminder_or_next_home(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    now = ROLLING_PASS
    _add_households(session, range(2, 3), timezone="Not/A_Real_Zone")
    session.add(
        _state(
            1,
            now=now,
            next_due_at=now,
        )
    )
    preference = get_or_create_preferences(session, user=affected_user)
    preference.default_timed_rules_json = json.dumps(
        [
            {
                "kind": "offset",
                "amount": 15,
                "unit": "minutes",
                "channels": ["in_app"],
            }
        ],
        separators=(",", ":"),
        sort_keys=True,
    )
    preference.updated_at = now
    event = _create(
        session,
        parent,
        _write(
            members,
            title="Independent reminder",
            start="2027-01-06T00:15",
            end="2027-01-06T00:45",
        ),
    )
    event.created_at = now
    session.flush()
    assert materialize_event_triggers(
        session, event, [affected_user], None, now=now
    ) == 1
    trigger = session.scalar(
        select(CalendarReminderTrigger).where(
            CalendarReminderTrigger.event_id == event.id,
            CalendarReminderTrigger.user_id == affected_user.id,
        )
    )
    assert trigger is not None

    first = run_calendar_due_pass_in_session(session, now=now, limit=10)

    assert first == {"claimed": 1, "queued": 1, "conflict_failed": 1}
    assert trigger.state == "queued"
    assert session.get(Notification, trigger.notification_id) is not None
    failed = session.get(CalendarConflictScanState, 2)
    assert failed is not None
    assert failed.failure_count == 1
    assert failed.last_error_code == "discovery_incomplete"
    assert failed.cursor is None
    assert failed.last_completed_at is None
    assert failed.retry_at == (now + timedelta(seconds=30)).replace(tzinfo=None)

    second = run_calendar_due_pass_in_session(
        session, now=now + timedelta(seconds=1), limit=10
    )

    assert second == {}
    assert session.get(CalendarConflictScanState, 1).last_completed_at is not None
    assert session.get(CalendarConflictScanState, 2).failure_count == 1


def test_mutable_page_rewinds_by_fingerprint_and_incomplete_retry_keeps_cursor(
    calendar_session,
    monkeypatch,
) -> None:
    session, _, affected_user, _, _ = calendar_session
    now = datetime(2027, 1, 6, 12, tzinfo=UTC)
    future_start = now + timedelta(hours=1)
    first = _pair(
        "b", start=future_start, end=future_start + timedelta(minutes=30)
    )
    later = _pair(
        "d",
        start=future_start + timedelta(hours=1),
        end=future_start + timedelta(hours=1, minutes=30),
    )
    inserted = _pair(
        "a",
        start=future_start + timedelta(hours=2),
        end=future_start + timedelta(hours=2, minutes=30),
    )
    past = _pair(
        "z",
        start=now - timedelta(hours=2),
        end=now - timedelta(hours=1),
    )
    pairs = [first, later, past]
    recorded: set[tuple[str, str, str, str]] = set()

    monkeypatch.setattr(
        conflict_scan,
        "affected_users_for_members",
        lambda *_args, **_kwargs: [affected_user],
    )

    def record(_session, *, pair, user):
        assert user.id == affected_user.id
        if pair.identity in recorded:
            return False
        recorded.add(pair.identity)
        return True

    monkeypatch.setattr(conflict_scan, "record_daily_conflict_notice", record)
    monkeypatch.setattr(
        conflict_scan,
        "discover_conflict_pairs",
        lambda *_args, **_kwargs: pairs,
    )

    initial = conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now, limit=1
    )
    state = session.get(CalendarConflictScanState, 1)
    assert initial == {"conflict_scanned": 1, "conflict_queued": 1}
    assert recorded == {first.identity}
    assert state.cursor is not None
    saved_cursor = state.cursor

    def incomplete(*_args, **_kwargs):
        raise ConflictDiscoveryIncomplete("private projection details")

    monkeypatch.setattr(conflict_scan, "discover_conflict_pairs", incomplete)
    failed = conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now + timedelta(seconds=1), limit=1
    )
    state = session.get(CalendarConflictScanState, 1)
    assert failed == {"conflict_failed": 1}
    assert state.cursor == saved_cursor
    assert state.last_completed_at is None
    assert state.last_error_code == "discovery_incomplete"

    pairs[:] = [inserted, later, past]
    monkeypatch.setattr(
        conflict_scan,
        "discover_conflict_pairs",
        lambda *_args, **_kwargs: pairs,
    )
    retry_time = now + timedelta(seconds=32)
    replay = conflict_scan.run_daily_conflict_scan_in_session(
        session, now=retry_time, limit=1
    )
    completed = conflict_scan.run_daily_conflict_scan_in_session(
        session, now=retry_time + timedelta(seconds=1), limit=1
    )

    assert replay == {"conflict_scanned": 1, "conflict_queued": 1}
    assert completed == {
        "conflict_scanned": 1,
        "conflict_queued": 1,
        "conflict_completed": 1,
    }
    assert recorded == {first.identity, inserted.identity, later.identity}
    state = session.get(CalendarConflictScanState, 1)
    assert state.cursor is None
    assert state.last_completed_at == (
        retry_time + timedelta(seconds=1)
    ).replace(tzinfo=None)


def test_same_clock_budget_rotates_across_due_household_backlogs(
    calendar_session,
    monkeypatch,
) -> None:
    session, _, _, _, _ = calendar_session
    now = datetime(2027, 1, 6, 12, tzinfo=UTC)
    _add_households(session, range(2, 3))
    session.add_all(
        _state(household_id, now=now, next_due_at=now)
        for household_id in (1, 2)
    )
    session.flush()
    start = now + timedelta(hours=1)
    pairs = [
        _pair("a", start=start, end=start + timedelta(minutes=30)),
        _pair(
            "b",
            start=start + timedelta(hours=1),
            end=start + timedelta(hours=1, minutes=30),
        ),
    ]
    monkeypatch.setattr(
        conflict_scan,
        "discover_conflict_pairs",
        lambda *_args, **_kwargs: pairs,
    )
    monkeypatch.setattr(
        conflict_scan,
        "affected_users_for_members",
        lambda *_args, **_kwargs: [],
    )

    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now, limit=1
    ) == {"conflict_scanned": 1}
    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now, limit=1
    ) == {"conflict_scanned": 1}

    assert session.get(CalendarConflictScanState, 1).cursor is not None
    assert session.get(CalendarConflictScanState, 2).cursor is not None
    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now, limit=1
    ) == {}


def test_timezone_change_restarts_due_horizon_at_dst_correct_local_midnight(
    calendar_session,
    monkeypatch,
) -> None:
    session, parent, _, _, _ = calendar_session
    now = datetime(2027, 1, 6, 6, 1, tzinfo=UTC)
    household = session.get(Household, parent.household_id)
    household.timezone = "America/Chicago"
    session.add(
        _state(
            1,
            now=now,
            next_due_at=now + timedelta(days=1),
            timezone="UTC",
            cursor=json.dumps(
                {"offset": 4, "fingerprint": "old"}, separators=(",", ":")
            ),
        )
    )
    session.flush()
    captured: dict[str, datetime] = {}

    def discover(_session, *, range_start, range_end, **_kwargs):
        captured.update(start=range_start, end=range_end)
        return []

    monkeypatch.setattr(conflict_scan, "discover_conflict_pairs", discover)

    result = conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now, limit=10
    )

    assert result == {}
    assert captured == {
        "start": datetime(2027, 1, 6, 6, 0, tzinfo=UTC),
        "end": datetime(2027, 4, 6, 5, 0, tzinfo=UTC),
    }
    state = session.get(CalendarConflictScanState, 1)
    assert state.timezone == "America/Chicago"
    assert state.scan_local_date.isoformat() == "2027-01-06"
    assert state.cursor is None


def test_invalid_changed_timezone_honors_retry_before_restarting_horizon(
    calendar_session,
    monkeypatch,
) -> None:
    session, parent, _, _, _ = calendar_session
    now = datetime(2027, 1, 6, 12, tzinfo=UTC)
    saved_cursor = json.dumps(
        {"offset": 4, "fingerprint": "0" * 64}, separators=(",", ":")
    )
    household = session.get(Household, parent.household_id)
    household.timezone = "Not/A_Real_Zone"
    _add_households(session, range(2, 3))
    session.add_all(
        [
            _state(
                1,
                now=now,
                next_due_at=now + timedelta(days=1),
                timezone="UTC",
                cursor=saved_cursor,
            ),
            _state(2, now=now, next_due_at=now + timedelta(seconds=1)),
        ]
    )
    session.flush()
    captured: list[tuple[int, datetime, datetime]] = []

    def discover(_session, *, household_id, range_start, range_end, **_kwargs):
        captured.append((household_id, range_start, range_end))
        return []

    monkeypatch.setattr(conflict_scan, "discover_conflict_pairs", discover)

    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now, limit=10
    ) == {"conflict_failed": 1}
    failed = session.get(CalendarConflictScanState, 1)
    assert failed.failure_count == 1
    assert failed.last_error_code == "discovery_incomplete"
    assert failed.retry_at == (now + timedelta(seconds=30)).replace(tzinfo=None)
    assert failed.cursor == saved_cursor

    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now + timedelta(seconds=1), limit=10
    ) == {}
    assert session.get(CalendarConflictScanState, 2).last_completed_at == (
        now + timedelta(seconds=1)
    ).replace(tzinfo=None)
    assert session.get(CalendarConflictScanState, 1).failure_count == 1
    assert captured == [
        (
            2,
            datetime(2027, 1, 6, tzinfo=UTC),
            datetime(2027, 4, 6, tzinfo=UTC),
        )
    ]

    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=now + timedelta(seconds=2), limit=10
    ) == {}
    assert session.get(CalendarConflictScanState, 1).failure_count == 1

    retry = now + timedelta(seconds=30)
    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=retry, limit=10
    ) == {"conflict_failed": 1}
    failed = session.get(CalendarConflictScanState, 1)
    assert failed.failure_count == 2
    assert failed.last_error_code == "discovery_incomplete"
    assert failed.retry_at == (retry + timedelta(seconds=60)).replace(tzinfo=None)
    assert failed.cursor == saved_cursor

    household.timezone = "America/Chicago"
    session.flush()
    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=retry + timedelta(seconds=1), limit=10
    ) == {}
    assert session.get(CalendarConflictScanState, 1).failure_count == 2
    assert session.get(CalendarConflictScanState, 1).cursor == saved_cursor

    recovered_at = retry + timedelta(seconds=60)
    assert conflict_scan.run_daily_conflict_scan_in_session(
        session, now=recovered_at, limit=10
    ) == {}
    recovered = session.get(CalendarConflictScanState, 1)
    assert recovered.failure_count == 0
    assert recovered.last_error_code == ""
    assert recovered.retry_at is None
    assert recovered.cursor is None
    assert recovered.timezone == "America/Chicago"
    assert recovered.scan_local_date.isoformat() == "2027-01-06"
    assert recovered.next_due_at == datetime(2027, 1, 7, 6)
    assert captured[-1] == (
        1,
        datetime(2027, 1, 6, 6, tzinfo=UTC),
        datetime(2027, 4, 6, 5, tzinfo=UTC),
    )
