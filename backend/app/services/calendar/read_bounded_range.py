"""Conservative physical-window planning for simple Calendar range pages."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, case, exists, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
    CalendarEventResource,
    CalendarEventTransportLeg,
    CalendarRecurrenceException,
)
from app.services.calendar.access import fail


MAX_ROOT_COVERAGE = 10_000
MAX_BOUNDED_ROOTS = 1_000


@dataclass(frozen=True)
class SQLiteReadSnapshot:
    """Identity of the SQLite transaction opened for one bounded range read."""

    _session_transaction: Any
    _driver_connection: Any


@dataclass(frozen=True)
class EmptyProjectionRelationsProof:
    household_id: int
    source_range_start: datetime
    source_range_end: datetime
    selection_range_start: datetime
    selection_range_end: datetime
    include_deleted: bool
    include_cancelled: bool
    _snapshot: SQLiteReadSnapshot


@dataclass(frozen=True)
class BoundedRangePlan:
    range_start: datetime
    range_end: datetime
    may_have_more_after_slice: bool
    root_count: int
    bounded_root_count: int
    empty_relations_proof: EmptyProjectionRelationsProof | None = None


def range_root_statement(
    *columns: Any,
    household_id: int,
    range_start: datetime,
    range_end: datetime,
    include_deleted: bool = False,
    include_cancelled: bool = False,
    person_ids: Sequence[str] | None = None,
    resource_ids: Sequence[str] | None = None,
    exclude_event_id: str | None = None,
):
    """Build the one authoritative household/UTC root-overlap selection."""
    override_ids = select(CalendarRecurrenceException.override_event_id).where(
        CalendarRecurrenceException.household_id == household_id,
        CalendarRecurrenceException.override_event_id.is_not(None),
    )
    moved_event = aliased(CalendarEvent)
    moved_roots = (
        select(CalendarRecurrenceException.event_id)
        .join(
            moved_event,
            and_(
                moved_event.id == CalendarRecurrenceException.override_event_id,
                moved_event.household_id == CalendarRecurrenceException.household_id,
            ),
        )
        .where(
            CalendarRecurrenceException.household_id == household_id,
            CalendarRecurrenceException.action == "override",
            moved_event.start_utc < range_end,
            moved_event.end_utc > range_start,
        )
    )
    statement = select(*columns).where(
        CalendarEvent.household_id == household_id,
        or_(
            and_(
                CalendarEvent.start_utc < range_end,
                or_(
                    CalendarEvent.end_utc > range_start,
                    CalendarEvent.recurrence_json.is_not(None),
                ),
            ),
            CalendarEvent.id.in_(moved_roots),
        ),
        CalendarEvent.id.not_in(override_ids),
    )
    if not include_deleted:
        statement = statement.where(CalendarEvent.deleted_at.is_(None))
    if not include_cancelled:
        statement = statement.where(CalendarEvent.status != "cancelled")
    if exclude_event_id is not None:
        statement = statement.where(CalendarEvent.id != exclude_event_id)
    if person_ids:
        matching = select(CalendarEventParticipant.event_id).where(
            CalendarEventParticipant.household_id == household_id,
            CalendarEventParticipant.member_id.in_(tuple(person_ids)),
        ).union(
            select(CalendarEventGrant.event_id).where(
                CalendarEventGrant.household_id == household_id,
                CalendarEventGrant.member_id.in_(tuple(person_ids)),
            )
        )
        matching_roots = select(CalendarRecurrenceException.event_id).where(
            CalendarRecurrenceException.household_id == household_id,
            CalendarRecurrenceException.override_event_id.in_(matching),
        )
        statement = statement.where(
            or_(CalendarEvent.id.in_(matching), CalendarEvent.id.in_(matching_roots))
        )
    if resource_ids:
        direct = select(CalendarEventResource.event_id).where(
            CalendarEventResource.household_id == household_id,
            CalendarEventResource.resource_id.in_(tuple(resource_ids)),
        )
        matching = direct.union(
            select(CalendarEventTransportLeg.event_id).where(
                CalendarEventTransportLeg.household_id == household_id
            )
        )
        matching_roots = select(CalendarRecurrenceException.event_id).where(
            CalendarRecurrenceException.household_id == household_id,
            CalendarRecurrenceException.override_event_id.in_(matching),
        )
        statement = statement.where(
            or_(CalendarEvent.id.in_(matching), CalendarEvent.id.in_(matching_roots))
        )
    return statement


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC)


def _relation_presence(household_id: int, root_ids: Any) -> tuple[Any, Any, Any]:
    return (
        exists(
            select(1).where(
                CalendarRecurrenceException.household_id == household_id,
                CalendarRecurrenceException.event_id.in_(root_ids),
            )
        ),
        exists(
            select(1).where(
                CalendarEventResource.household_id == household_id,
                CalendarEventResource.event_id.in_(root_ids),
            )
        ),
        exists(
            select(1).where(
                CalendarEventTransportLeg.household_id == household_id,
                CalendarEventTransportLeg.event_id.in_(root_ids),
            )
        ),
    )


def should_open_bounded_snapshot(
    session: Session,
    *,
    household_id: int,
    range_start: datetime,
    range_end: datetime,
    include_deleted: bool,
    include_cancelled: bool,
    limit: int,
) -> bool:
    """Cheap preflight; the in-snapshot planner repeats every safety decision."""
    roots = range_root_statement(
        CalendarEvent.id,
        household_id=household_id,
        range_start=range_start,
        range_end=range_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
    ).limit(limit + 2).subquery()
    count = int(session.scalar(select(func.count()).select_from(roots)) or 0)
    return count > limit + 1


def open_sqlite_read_snapshot(session: Session) -> SQLiteReadSnapshot | None:
    """Start a real SQLite read transaction before the bounded multi-read plan."""
    connection = session.connection()
    if connection.dialect.name != "sqlite":
        return None
    driver = connection.connection.driver_connection
    if not driver.in_transaction:
        connection.exec_driver_sql("BEGIN")
    transaction = session.get_transaction()
    if transaction is None or not driver.in_transaction:
        return None
    return SQLiteReadSnapshot(transaction, driver)


def _snapshot_is_current(session: Session, snapshot: SQLiteReadSnapshot) -> bool:
    if session.get_transaction() is not snapshot._session_transaction:
        return False
    connection = session.connection()
    return bool(
        connection.dialect.name == "sqlite"
        and connection.connection.driver_connection is snapshot._driver_connection
        and snapshot._driver_connection.in_transaction
    )


def projection_relations_proven_empty(
    session: Session,
    *,
    proof: EmptyProjectionRelationsProof | None,
    household_id: int,
    source_range_start: datetime,
    source_range_end: datetime,
    selection_range_start: datetime,
    selection_range_end: datetime,
    include_deleted: bool,
    include_cancelled: bool,
    person_ids: Sequence[str] | None,
    resource_ids: Sequence[str] | None,
    exclude_event_id: str | None,
) -> bool:
    """Validate one planner proof against its still-open SQLite transaction."""
    return bool(
        proof is not None
        and not person_ids
        and not resource_ids
        and exclude_event_id is None
        and proof.household_id == household_id
        and proof.source_range_start == source_range_start
        and proof.source_range_end == source_range_end
        and proof.selection_range_start == selection_range_start
        and proof.selection_range_end == selection_range_end
        and proof.include_deleted is include_deleted
        and proof.include_cancelled is include_cancelled
        and _snapshot_is_current(session, proof._snapshot)
    )


def plan_bounded_range(
    session: Session,
    *,
    household_id: int,
    range_start: datetime,
    range_end: datetime,
    include_deleted: bool,
    include_cancelled: bool,
    cursor_key: tuple[datetime, str, str] | None,
    limit: int,
    snapshot: SQLiteReadSnapshot | None = None,
) -> BoundedRangePlan | None:
    roots = range_root_statement(
        CalendarEvent.id,
        CalendarEvent.start_utc,
        CalendarEvent.end_utc,
        CalendarEvent.recurrence_json,
        CalendarEvent.series_parent_id,
        CalendarEvent.timezone,
        CalendarEvent.all_day,
        CalendarEvent.tags_json,
        CalendarEvent.start_local,
        CalendarEvent.end_local,
        CalendarEvent.start_offset_choice,
        CalendarEvent.end_offset_choice,
        household_id=household_id,
        range_start=range_start,
        range_end=range_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
    ).subquery()
    root_ids = select(roots.c.id)
    unusual_row = or_(
        roots.c.recurrence_json.is_not(None),
        roots.c.series_parent_id.is_not(None),
        roots.c.all_day.is_(True),
        roots.c.tags_json != "[]",
        func.length(roots.c.start_local) != 16,
        func.length(roots.c.end_local) != 16,
        func.datetime(roots.c.start_local).is_(None),
        func.datetime(roots.c.end_local).is_(None),
        roots.c.start_offset_choice.is_not(None),
        roots.c.end_offset_choice.is_not(None),
        func.julianday(roots.c.end_utc) - func.julianday(roots.c.start_utc) > 367,
    )
    relation_presence = _relation_presence(household_id, root_ids)
    snapshot_verified = snapshot is not None and _snapshot_is_current(
        session, snapshot
    )
    summary = session.execute(
        select(
            func.count(),
            func.max(
                case(
                    (unusual_row, 1),
                    else_=0,
                )
            ),
            func.min(roots.c.timezone),
            func.max(roots.c.timezone),
            *relation_presence,
        ).select_from(roots)
    ).one()
    root_count = int(summary[0] or 0)
    if root_count > MAX_ROOT_COVERAGE:
        fail("page_incomplete", "Calendar event coverage is incomplete.", 422)
    if root_count <= limit + 1 or bool(summary[1]) or any(summary[4:7]):
        return None
    source_relations_proven_empty = bool(
        snapshot_verified
        and snapshot is not None
        and _snapshot_is_current(session, snapshot)
    )
    if summary[2] != summary[3]:
        return None
    try:
        ZoneInfo(str(summary[2]))
    except ZoneInfoNotFoundError:
        return None

    candidates = select(
        roots.c.id,
        roots.c.start_utc,
        roots.c.end_utc,
        roots.c.start_local,
    )
    if cursor_key is not None:
        cursor_start, cursor_event_id, cursor_occurrence_key = cursor_key
        candidates = candidates.where(
            or_(
                roots.c.start_utc > cursor_start,
                and_(
                    roots.c.start_utc == cursor_start,
                    roots.c.id > cursor_event_id,
                ),
                and_(
                    roots.c.start_utc == cursor_start,
                    roots.c.id == cursor_event_id,
                    roots.c.start_local > cursor_occurrence_key,
                ),
            )
        )
    rows = list(
        session.execute(
            candidates.order_by(roots.c.start_utc, roots.c.id).limit(limit + 2)
        )
    )
    if not rows:
        return None
    page_candidates = rows[: limit + 1]
    coverage_start = max(range_start, _utc(page_candidates[0].start_utc))
    coverage_end = min(range_end, max(_utc(row.end_utc) for row in page_candidates))
    if not range_start <= coverage_start < coverage_end <= range_end:
        return None
    bounded_roots = range_root_statement(
        CalendarEvent.id,
        household_id=household_id,
        range_start=coverage_start,
        range_end=coverage_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
    ).subquery()
    # With identical household/deletion selectors and no excluded IDs, root
    # overlap is monotone for a clamped interval. This holds for both direct
    # event overlap and moved-override overlap in range_root_statement.
    reuse_source_relation_proof = bool(
        source_relations_proven_empty
        and snapshot is not None
        and _snapshot_is_current(session, snapshot)
    )
    bounded_relation_presence = (
        ()
        if reuse_source_relation_proof
        else _relation_presence(household_id, select(bounded_roots.c.id))
    )
    bounded_summary = session.execute(
        select(
            func.count(),
            *bounded_relation_presence,
        ).select_from(bounded_roots)
    ).one()
    bounded_root_count = int(bounded_summary[0] or 0)
    if bounded_root_count > MAX_BOUNDED_ROOTS or any(bounded_summary[1:]):
        return None
    if reuse_source_relation_proof and (
        snapshot is None or not _snapshot_is_current(session, snapshot)
    ):
        return None
    empty_relations_proof = None
    if (
        snapshot_verified
        and snapshot is not None
        and _snapshot_is_current(session, snapshot)
    ):
        empty_relations_proof = EmptyProjectionRelationsProof(
            household_id=household_id,
            source_range_start=range_start,
            source_range_end=range_end,
            selection_range_start=coverage_start,
            selection_range_end=coverage_end,
            include_deleted=include_deleted,
            include_cancelled=include_cancelled,
            _snapshot=snapshot,
        )
    return BoundedRangePlan(
        range_start=coverage_start,
        range_end=coverage_end,
        may_have_more_after_slice=len(rows) > limit + 1,
        root_count=root_count,
        bounded_root_count=bounded_root_count,
        empty_relations_proof=empty_relations_proof,
    )


__all__ = [
    "BoundedRangePlan",
    "EmptyProjectionRelationsProof",
    "MAX_BOUNDED_ROOTS",
    "MAX_ROOT_COVERAGE",
    "open_sqlite_read_snapshot",
    "plan_bounded_range",
    "projection_relations_proven_empty",
    "range_root_statement",
    "should_open_bounded_snapshot",
]
