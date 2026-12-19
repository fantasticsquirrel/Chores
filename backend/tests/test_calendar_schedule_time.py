from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

import pytest

from app.services.calendar.recurrence import (
    OccurrenceException,
    RecurrenceFrequency,
    RecurrenceRule,
    RecurrenceSchedule,
    expand_recurrence,
)
from app.services.calendar.schedule import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    ScheduleLimitError,
    UnknownTimeZoneError,
    resolve_local_time,
)


def test_local_time_requires_explicit_fold_and_offers_gap_alternative() -> None:
    ambiguous = datetime(2026, 11, 1, 1, 30)
    with pytest.raises(AmbiguousLocalTimeError) as caught:
        resolve_local_time(ambiguous, "America/Chicago")

    assert [choice.utcoffset() for choice in caught.value.alternatives] == [
        timedelta(hours=-5),
        timedelta(hours=-6),
    ]
    assert resolve_local_time(ambiguous, "America/Chicago", fold=1).astimezone(UTC) == datetime(
        2026, 11, 1, 7, 30, tzinfo=UTC
    )

    with pytest.raises(NonexistentLocalTimeError) as missing:
        resolve_local_time(datetime(2026, 3, 8, 2, 30), "America/Chicago")
    assert missing.value.alternative.replace(tzinfo=None) == datetime(2026, 3, 8, 3, 0)

    with pytest.raises(UnknownTimeZoneError):
        resolve_local_time(datetime(2026, 1, 1, 9), "Mars/Olympus_Mons")
    assert resolve_local_time(
        datetime(2026, 3, 8, 2, 30), "America/Chicago", recurring=True
    ) is None


def test_daily_recurrence_keeps_wall_time_and_skips_nonexistent_time() -> None:
    schedule = RecurrenceSchedule(
        start_local=datetime(2026, 3, 7, 2, 30),
        duration=timedelta(hours=1),
        zone="America/Chicago",
        rule=RecurrenceRule(frequency=RecurrenceFrequency.DAILY, count=3),
    )

    occurrences = expand_recurrence(
        schedule,
        window_start=datetime(2026, 3, 7, tzinfo=UTC),
        window_end=datetime(2026, 3, 12, tzinfo=UTC),
    )

    assert [item.start_local for item in occurrences] == [
        datetime(2026, 3, 7, 2, 30),
        datetime(2026, 3, 9, 2, 30),
        datetime(2026, 3, 10, 2, 30),
    ]
    assert [item.start_utc.hour for item in occurrences] == [8, 7, 7]


def test_real_months_last_day_and_leap_day_are_not_fixed_durations() -> None:
    by_31 = RecurrenceSchedule(
        start_local=datetime(2026, 1, 31, 9),
        duration=timedelta(hours=1),
        zone="UTC",
        rule=RecurrenceRule(frequency=RecurrenceFrequency.MONTHLY, count=3, month_day=31),
    )
    last_day = RecurrenceSchedule(
        start_local=datetime(2026, 1, 31, 9),
        duration=timedelta(hours=1),
        zone="UTC",
        rule=RecurrenceRule(frequency=RecurrenceFrequency.MONTHLY, count=3, last_day=True),
    )
    leap_day = RecurrenceSchedule(
        start_local=datetime(2024, 2, 29, 9),
        duration=timedelta(hours=1),
        zone="UTC",
        rule=RecurrenceRule(frequency=RecurrenceFrequency.YEARLY, count=2),
    )
    window_start = datetime(2024, 1, 1, tzinfo=UTC)
    window_end = datetime(2030, 1, 1, tzinfo=UTC)

    assert [item.start_local.date() for item in expand_recurrence(by_31, window_start=window_start, window_end=window_end)] == [
        date(2026, 1, 31), date(2026, 3, 31), date(2026, 5, 31)
    ]
    assert [item.start_local.date() for item in expand_recurrence(last_day, window_start=window_start, window_end=window_end)] == [
        date(2026, 1, 31), date(2026, 2, 28), date(2026, 3, 31)
    ]
    assert [item.start_local.date() for item in expand_recurrence(leap_day, window_start=window_start, window_end=window_end)] == [
        date(2024, 2, 29), date(2028, 2, 29)
    ]


def test_moved_exception_uses_original_identity_only_at_destination() -> None:
    schedule = RecurrenceSchedule(
        start_local=datetime(2026, 4, 1, 9),
        duration=timedelta(hours=1),
        zone="UTC",
        rule=RecurrenceRule(frequency=RecurrenceFrequency.DAILY, count=4),
    )
    exceptions = [
        OccurrenceException(
            original_start_local=datetime(2026, 4, 2, 9),
            moved_start_local=datetime(2026, 5, 2, 14),
        ),
        OccurrenceException(original_start_local=datetime(2026, 4, 3, 9), cancelled=True),
    ]

    april = expand_recurrence(
        schedule,
        window_start=datetime(2026, 4, 1, tzinfo=UTC),
        window_end=datetime(2026, 5, 1, tzinfo=UTC),
        exceptions=exceptions,
    )
    may = expand_recurrence(
        schedule,
        window_start=datetime(2026, 5, 1, tzinfo=UTC),
        window_end=datetime(2026, 6, 1, tzinfo=UTC),
        exceptions=exceptions,
    )

    assert [item.start_local for item in april] == [datetime(2026, 4, 1, 9), datetime(2026, 4, 4, 9)]
    assert [(item.original_start_local, item.start_local) for item in may] == [
        (datetime(2026, 4, 2, 9), datetime(2026, 5, 2, 14))
    ]


def test_expansion_is_hard_bounded() -> None:
    schedule = RecurrenceSchedule(
        start_local=datetime(2026, 1, 1),
        duration=timedelta(minutes=5),
        zone="UTC",
        rule=RecurrenceRule(frequency=RecurrenceFrequency.DAILY),
    )
    with pytest.raises(ScheduleLimitError):
        expand_recurrence(
            schedule,
            window_start=datetime(2026, 1, 1, tzinfo=UTC),
            window_end=datetime(2027, 1, 1, tzinfo=UTC),
            limit=100,
        )
