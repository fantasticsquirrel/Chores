"""Independent, resumable household-local daily Calendar conflict sweep."""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
import hashlib
import json
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, case, func, or_, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.models.calendar_conflict_scan import CalendarConflictScanState
from app.models.identity import Household
from app.models.modules import HouseholdModuleAccess, Module
from app.services.calendar.access import CalendarError
from app.services.calendar.conflict_discovery import (
    ConflictDiscoveryIncomplete,
    ConflictPair,
    discover_conflict_pairs,
)
from app.services.calendar.conflict_notices import (
    affected_users_for_members,
    record_daily_conflict_notice,
)
from app.services.calendar.schedule import ScheduleError


ROLLING_LOCAL_DAYS = 90
TIMEZONE_VERSION = "zoneinfo-v1"


def _db_time(value: datetime) -> datetime:
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value


def _aware_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _local_midnight(value: date, zone: ZoneInfo) -> datetime:
    # Calendar rolling boundaries are local civil midnights. ZoneInfo's fold=0
    # is deterministic for the rare zones whose transition happens at midnight.
    return datetime.combine(value, time.min, tzinfo=zone).astimezone(UTC)


def _due_household(
    session: Session, *, clock: datetime
) -> Household | None:
    """Select one enabled due household without materializing the population."""

    state = CalendarConflictScanState
    changed_zone = or_(
        state.timezone != Household.timezone,
        state.timezone_version != TIMEZONE_VERSION,
    )
    prompt_changed_zone = and_(changed_zone, state.retry_at.is_(None))
    effective_due = case(
        (state.household_id.is_(None), Household.created_at),
        (changed_zone, clock),
        else_=state.next_due_at,
    )
    return session.scalar(
        select(Household)
        .join(
            HouseholdModuleAccess,
            HouseholdModuleAccess.household_id == Household.id,
        )
        .join(Module, Module.key == HouseholdModuleAccess.module_key)
        .outerjoin(state, state.household_id == Household.id)
        .where(
            HouseholdModuleAccess.module_key == "calendar",
            HouseholdModuleAccess.enabled.is_(True),
            Module.enabled.is_(True),
            or_(
                state.household_id.is_(None),
                state.next_due_at <= clock,
                prompt_changed_zone,
            ),
        )
        .order_by(
            effective_due,
            func.coalesce(state.updated_at, Household.created_at),
            func.coalesce(state.last_completed_at, Household.created_at),
            Household.id,
        )
        .limit(1)
    )


def _state_for_household(
    session: Session,
    *,
    household: Household,
    current: datetime,
) -> CalendarConflictScanState:
    now_db = _db_time(current)
    session.execute(
        sqlite_insert(CalendarConflictScanState)
        .values(
            household_id=household.id,
            scan_local_date=current.date(),
            timezone=household.timezone,
            timezone_version=TIMEZONE_VERSION,
            cursor=None,
            failure_count=0,
            retry_at=None,
            last_failure_at=None,
            last_error_code="",
            last_completed_at=None,
            next_due_at=now_db,
            created_at=now_db,
            updated_at=now_db,
        )
        .on_conflict_do_nothing(index_elements=["household_id"])
    )
    session.flush()
    state = session.get(CalendarConflictScanState, household.id)
    if state is None:
        raise RuntimeError("Calendar conflict scan state was not initialized.")
    return state


def _cursor_progress(
    state: CalendarConflictScanState,
) -> tuple[int, str | None]:
    if state.cursor is None:
        return 0, None
    try:
        payload = json.loads(state.cursor)
        offset = int(payload["offset"])
        fingerprint = payload.get("fingerprint")
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise ConflictDiscoveryIncomplete("invalid_scan_cursor") from exc
    if offset < 0 or (
        fingerprint is not None
        and (
            not isinstance(fingerprint, str)
            or len(fingerprint) != 64
            or any(character not in "0123456789abcdef" for character in fingerprint)
        )
    ):
        raise ConflictDiscoveryIncomplete("invalid_scan_cursor")
    return offset, fingerprint


def _pairs_fingerprint(pairs: list[ConflictPair]) -> str:
    digest = hashlib.sha256()
    for pair in pairs:
        digest.update(
            json.dumps(pair.sort_key, separators=(",", ":")).encode("utf-8")
        )
        digest.update(b"\n")
    return digest.hexdigest()


def _prepare_sweep(
    state: CalendarConflictScanState,
    *,
    household: Household,
    current: datetime,
) -> ZoneInfo:
    try:
        zone = ZoneInfo(household.timezone)
    except ZoneInfoNotFoundError as exc:
        raise ConflictDiscoveryIncomplete("invalid_household_timezone") from exc
    local_date = current.astimezone(zone).date()
    if (
        state.scan_local_date != local_date
        or state.timezone != household.timezone
        or state.timezone_version != TIMEZONE_VERSION
        or (state.cursor is None and state.last_completed_at is None)
    ):
        state.scan_local_date = local_date
        state.timezone = household.timezone
        state.timezone_version = TIMEZONE_VERSION
        state.cursor = None
    return zone


def _scan_household(
    session: Session,
    *,
    household: Household,
    state: CalendarConflictScanState,
    current: datetime,
    limit: int,
) -> tuple[int, bool, int]:
    now_db = _db_time(current)
    # Force SQLite's write lock before projection reads. The outer reminder
    # refresh normally already did this, while this keeps direct scan callers
    # and empty refresh passes on the same transactional footing.
    session.execute(
        update(CalendarConflictScanState)
        .where(CalendarConflictScanState.household_id == household.id)
        .values(updated_at=now_db)
    )
    session.flush()
    zone = _prepare_sweep(
        state, household=household, current=current
    )
    range_start = _local_midnight(state.scan_local_date, zone)
    range_end = _local_midnight(
        state.scan_local_date + timedelta(days=ROLLING_LOCAL_DAYS), zone
    )
    pairs = sorted(
        (
            pair
            for pair in discover_conflict_pairs(
                session,
                household_id=household.id,
                range_start=range_start,
                range_end=range_end,
                require_series=True,
            )
            if _aware_utc(pair.overlap_end) > current
        ),
        key=lambda pair: pair.sort_key,
    )
    fingerprint = _pairs_fingerprint(pairs)
    offset, previous_fingerprint = _cursor_progress(state)
    if previous_fingerprint != fingerprint or offset > len(pairs):
        # Insertions, deletions, and identity changes invalidate offset paging.
        # Replaying from zero is safe because pair witnesses are transactional.
        offset = 0
    selected = pairs[offset : offset + limit]
    queued = 0
    for pair in selected:
        for user in affected_users_for_members(
            session,
            household_id=household.id,
            member_ids=(pair.subject_id,),
        ):
            if record_daily_conflict_notice(session, pair=pair, user=user):
                queued += 1
    next_offset = offset + len(selected)
    complete = next_offset >= len(pairs)
    state.failure_count = 0
    state.retry_at = None
    state.last_failure_at = None
    state.last_error_code = ""
    state.updated_at = now_db
    if complete:
        state.cursor = None
        state.last_completed_at = now_db
        state.next_due_at = _db_time(
            _local_midnight(state.scan_local_date + timedelta(days=1), zone)
        )
    else:
        state.cursor = json.dumps(
            {"fingerprint": fingerprint, "offset": next_offset},
            separators=(",", ":"),
        )
        # Move this household behind peers that were already due at this clock.
        # A later timer tick resumes it, while repeated same-clock calls can
        # spend their one-household budget on every peer once.
        state.next_due_at = _db_time(current + timedelta(microseconds=1))
    session.flush()
    return queued, complete, len(selected)


def _record_failure(
    state: CalendarConflictScanState,
    *,
    current: datetime,
    code: str,
) -> None:
    now_db = _db_time(current)
    state.failure_count += 1
    delay = min(3600, 30 * (2 ** min(state.failure_count - 1, 7)))
    retry = current + timedelta(seconds=delay)
    state.retry_at = _db_time(retry)
    state.next_due_at = _db_time(retry)
    state.last_failure_at = now_db
    state.last_error_code = code[:64]
    state.updated_at = now_db


def _failure_code(exc: BaseException) -> str:
    """Map failures to fixed, non-sensitive codes without reading arguments."""

    if isinstance(exc, ConflictDiscoveryIncomplete):
        return "discovery_incomplete"
    if isinstance(exc, CalendarError):
        return "calendar_error"
    if isinstance(exc, ScheduleError):
        return "schedule_error"
    if isinstance(exc, LookupError):
        return "lookup_error"
    if isinstance(exc, TypeError):
        return "type_error"
    if isinstance(exc, ValueError):
        return "value_error"
    return "scan_failed"


def run_daily_conflict_scan_in_session(
    session: Session,
    *,
    now: datetime,
    limit: int,
) -> dict[str, int]:
    """Advance at most one fair household sweep without blocking reminders."""

    current = _aware_utc(now)
    clock = _db_time(current)
    household = _due_household(session, clock=clock)
    if household is None:
        return {}
    state: CalendarConflictScanState | None = None
    try:
        state = _state_for_household(
            session, household=household, current=current
        )
        with session.begin_nested():
            queued, complete, scanned = _scan_household(
                session,
                household=household,
                state=state,
                current=current,
                limit=limit,
            )
        if not scanned:
            return {}
        result = {"conflict_scanned": 1}
        if queued:
            result["conflict_queued"] = queued
        if complete:
            result["conflict_completed"] = 1
        return result
    except (
        CalendarError,
        ConflictDiscoveryIncomplete,
        LookupError,
        ScheduleError,
        TypeError,
        ValueError,
    ) as exc:
        if state is not None:
            session.expire(state)
        state = session.get(CalendarConflictScanState, household.id)
        if state is None:
            raise
        _record_failure(
            state,
            current=current,
            code=_failure_code(exc),
        )
        session.flush()
        return {"conflict_failed": 1}


__all__ = ["run_daily_conflict_scan_in_session"]
