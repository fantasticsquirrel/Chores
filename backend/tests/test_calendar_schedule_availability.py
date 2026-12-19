from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from types import SimpleNamespace

import pytest

from app.services.calendar.availability import (
    AvailabilityChangedError,
    AvailabilitySearch,
    BusyInterval,
    CandidateInterval,
    ConflictSeverity,
    Coverage,
    build_conflict_token,
    classify_conflicts,
    recheck_availability,
    recheck_for_write,
    suggest_recurring_times,
    suggest_times,
)
from app.schemas.calendar import RecurrenceRule
from app.services.calendar.schedule import recheck_conflicts


def utc(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 6, 1, hour, minute, tzinfo=UTC)


def test_half_open_edges_and_travel_buffers() -> None:
    candidate = CandidateInterval(
        start=utc(16),
        end=utc(17),
        required_subject_ids=("child:1",),
    )
    touching = BusyInterval(
        start=utc(15),
        end=utc(16),
        subject_id="child:1",
        severity=ConflictSeverity.BLOCKING,
    )
    assert classify_conflicts(candidate, [touching]).conflicts == ()

    with_travel = BusyInterval(
        start=utc(15),
        end=utc(16),
        subject_id="child:1",
        severity=ConflictSeverity.BLOCKING,
        buffer_after=timedelta(minutes=15),
    )
    result = classify_conflicts(candidate, [with_travel])
    assert len(result.conflicts) == 1
    assert result.conflicts[0].overlap_start == utc(16)
    assert result.conflicts[0].overlap_end == utc(16, 15)


def test_private_busy_is_redacted_and_nonshareable_is_unknown() -> None:
    candidate = CandidateInterval(utc(16), utc(17), required_subject_ids=("user:2",))
    redacted = BusyInterval(
        utc(16, 15), utc(16, 45), "user:2", ConflictSeverity.BLOCKING,
        detail="Private therapy at identifying location",
        reveal_details=False,
        share_busy=True,
    )
    hidden = BusyInterval(
        utc(16, 30), utc(17, 30), "user:2", ConflictSeverity.BLOCKING,
        detail="Secret title",
        reveal_details=False,
        share_busy=False,
    )

    result = classify_conflicts(candidate, [redacted, hidden])

    assert result.conflicts[0].label == "Busy"
    assert result.conflicts[0].source_id is None
    assert result.conflicts[1].severity is ConflictSeverity.UNKNOWN
    assert result.conflicts[1].label == "Availability unknown"
    assert "therapy" not in repr(result).lower()
    assert "secret" not in repr(result).lower()


def test_suggestions_rank_clear_required_time_before_optional_clash() -> None:
    search = AvailabilitySearch(
        window_start=utc(9),
        window_end=utc(13),
        duration=timedelta(hours=1),
        zone="UTC",
        required_subject_ids=("child:1",),
        optional_subject_ids=("user:2",),
        earliest_local=time(9),
        latest_local=time(13),
        step=timedelta(minutes=30),
        max_results=3,
    )
    busy = [
        BusyInterval(utc(9), utc(10), "child:1", ConflictSeverity.BLOCKING),
        BusyInterval(utc(10), utc(11), "user:2", ConflictSeverity.WARNING),
    ]

    suggestions = suggest_times(search, busy)

    assert [item.start for item in suggestions] == [utc(11), utc(11, 30), utc(12)]
    assert all(item.optional_conflicts == 0 for item in suggestions)


def test_unknown_or_truncated_coverage_never_returns_all_clear() -> None:
    candidate = CandidateInterval(utc(16), utc(17), required_subject_ids=("child:1",))
    result = classify_conflicts(
        candidate,
        [],
        coverage=Coverage(checked_through=utc(16, 30), complete=False),
    )

    assert result.complete is False
    assert result.all_clear is False
    assert result.conflicts[0].severity is ConflictSeverity.UNKNOWN


def test_save_recheck_detects_changed_sources_and_token() -> None:
    candidate = CandidateInterval(utc(16), utc(17), required_subject_ids=("child:1",))
    original = classify_conflicts(candidate, [])
    token = build_conflict_token(
        candidate,
        original,
        source_revisions={"opaque-a": 1},
        checked_through=utc(18),
    )
    assert recheck_availability(
        candidate,
        original,
        expected_conflict_token=token,
        source_revisions={"opaque-a": 1},
        checked_through=utc(18),
    ).token == token

    changed = classify_conflicts(
        candidate,
        [BusyInterval(utc(16), utc(17), "child:1", ConflictSeverity.BLOCKING)],
    )
    with pytest.raises(AvailabilityChangedError):
        recheck_availability(
            candidate,
            changed,
            expected_conflict_token=token,
            source_revisions={"opaque-a": 2},
            checked_through=utc(18),
        )


def test_recurring_suggestions_reject_a_later_occurrence_conflict() -> None:
    search = AvailabilitySearch(
        window_start=datetime(2026, 6, 1, 9, tzinfo=UTC),
        window_end=datetime(2026, 6, 4, 13, tzinfo=UTC),
        duration=timedelta(hours=1),
        zone="UTC",
        required_subject_ids=("child:1",),
        earliest_local=time(9),
        latest_local=time(13),
        step=timedelta(hours=1),
    )
    recurrence = RecurrenceRule.model_validate(
        {"frequency": "daily", "end": {"kind": "after_count", "count": 3}}
    )
    later_conflict = BusyInterval(
        datetime(2026, 6, 2, 9, tzinfo=UTC),
        datetime(2026, 6, 2, 10, tzinfo=UTC),
        "child:1",
        ConflictSeverity.BLOCKING,
    )

    suggestions = suggest_recurring_times(search, [later_conflict], recurrence)

    assert suggestions[0].start == datetime(2026, 6, 1, 10, tzinfo=UTC)


def test_transactional_recheck_detects_revision_change_before_overlap_override() -> None:
    candidate = CandidateInterval(utc(16), utc(17), required_subject_ids=("child:1",))
    row = SimpleNamespace(
        event_id="opaque-event",
        revision=1,
        start_utc=utc(16),
        end_utc=utc(17),
        person_ids=("child:1",),
        resource_ids=(),
        title=None,
        can_reveal=False,
        share_busy=True,
    )
    preview = classify_conflicts(
        candidate,
        [BusyInterval(utc(16), utc(17), "child:1", ConflictSeverity.BLOCKING)],
    )
    token = build_conflict_token(
        candidate,
        preview,
        source_revisions={"opaque-event": 1},
        checked_through=candidate.end,
    )

    def fetch(_session, _actor, **_kwargs):
        return SimpleNamespace(items=(row,), complete=True, checked_through=candidate.end)

    accepted = recheck_for_write(
        object(), object(), candidate,
        expected_conflict_token=token,
        allow_overlap=True,
        occurrence_fetcher=fetch,
    )
    assert accepted.token == token

    row.revision = 2
    with pytest.raises(AvailabilityChangedError):
        recheck_for_write(
            object(), object(), candidate,
            expected_conflict_token=token,
            allow_overlap=True,
            occurrence_fetcher=fetch,
        )


def test_conflict_token_is_actor_bound_and_expires() -> None:
    candidate = CandidateInterval(utc(16), utc(17), required_subject_ids=("child:1",))
    result = classify_conflicts(candidate, [])
    issued = datetime(2026, 6, 1, 15, 55, tzinfo=UTC)
    token = build_conflict_token(
        candidate,
        result,
        source_revisions={},
        checked_through=candidate.end,
        actor_id=7,
        issued_at=issued,
        secret="test-secret",
    )
    assert recheck_availability(
        candidate,
        result,
        expected_conflict_token=token,
        source_revisions={},
        checked_through=candidate.end,
        actor_id=7,
        secret="test-secret",
        now=issued + timedelta(minutes=4),
    ).token == token

    with pytest.raises(AvailabilityChangedError):
        recheck_availability(
            candidate,
            result,
            expected_conflict_token=token,
            source_revisions={},
            checked_through=candidate.end,
            actor_id=8,
            secret="test-secret",
            now=issued + timedelta(minutes=4),
        )
    with pytest.raises(AvailabilityChangedError):
        recheck_availability(
            candidate,
            result,
            expected_conflict_token=token,
            source_revisions={},
            checked_through=candidate.end,
            actor_id=7,
            secret="test-secret",
            now=issued + timedelta(minutes=6),
        )


def test_core_recheck_expands_later_recurring_occurrences() -> None:
    event = SimpleNamespace(
        id="candidate-event",
        starts_at=datetime(2026, 6, 1, 9, tzinfo=UTC),
        ends_at=datetime(2026, 6, 1, 10, tzinfo=UTC),
        timezone="UTC",
        recurrence_timezone="UTC",
        recurrence_rule={
            "frequency": "daily",
            "interval": 1,
            "end": {"kind": "after_count", "count": 3},
        },
        all_day=False,
        participants=[SimpleNamespace(person_id="child:1", role="required")],
        resources=[],
    )
    later_busy = SimpleNamespace(
        event_id="other-event",
        revision=1,
        start_utc=datetime(2026, 6, 2, 9, tzinfo=UTC),
        end_utc=datetime(2026, 6, 2, 10, tzinfo=UTC),
        person_ids=("child:1",),
        resource_ids=(),
        title=None,
        can_reveal=False,
        share_busy=True,
    )

    def fetch(_session, **kwargs):
        assert kwargs["range_end"] > later_busy.end_utc
        return [later_busy]

    result = recheck_conflicts(
        object(),
        household_id=1,
        identity=object(),
        event=event,
        range_fetcher=fetch,
    )

    assert result.blocking is True
    assert result.conflicts[0].overlap_start == later_busy.start_utc
