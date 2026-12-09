from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta
import logging
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models import (
    Child,
    Chore,
    ChoreAllowedChild,
    ChoreRotationMember,
    ChoreRotationState,
    CompletionRecord,
    Household,
    HomeschoolAttendance,
    HomeschoolSubject,
    Notification,
    Submission,
    SubmissionItem,
    Transaction,
    User,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    CompletionStatus,
    SubmissionStatus,
)
from app.modules import MODULE_CHORES, MODULE_HOMESCHOOL
from app.schemas.parent_today import (
    ParentToday,
    TodayHousehold,
    TodaySample,
    TodaySectionKey,
    TodaySectionOk,
    TodaySectionUnavailable,
)
from app.services.chores.rotation import rotation_assignee_id
from app.services.chores.scheduling import scheduled_occurrence_from_latest_completion
from app.services.modules import ModuleService, module_keys

logger = logging.getLogger(__name__)
_SAMPLE_LIMIT = 3
_module_service = ModuleService()


class _ParentTodayLoadError(RuntimeError):
    """Opaque boundary error for request-fatal Today context loads."""


def utc_now() -> datetime:
    return datetime.now(UTC)


def _household_clock(household: Household, now: datetime) -> tuple[date, str]:
    zone = ZoneInfo(household.timezone)
    local_date = now.astimezone(zone).date()
    next_local_day = datetime.combine(local_date + timedelta(days=1), time.min, tzinfo=zone)
    next_day_at = next_local_day.astimezone(UTC).isoformat().replace("+00:00", "Z")
    return local_date, next_day_at


def _household_summary(session: Session, household_id: int) -> TodayHousehold:
    active_children = select(func.count(Child.id)).where(
        Child.household_id == household_id, Child.active.is_(True)
    ).scalar_subquery()
    total_owed = select(func.coalesce(func.sum(Transaction.amount_cents), 0)).where(
        Transaction.household_id == household_id
    ).scalar_subquery()
    row = session.execute(select(active_children, total_owed)).one()
    return TodayHousehold(active_children=int(row[0]), total_owed_cents=int(row[1]))


def _approvals_section(session: Session, user: User) -> TodaySectionOk:
    pending_items = (
        select(func.count(SubmissionItem.id))
        .where(
            SubmissionItem.submission_id == Submission.id,
            SubmissionItem.status == SubmissionStatus.PENDING,
        )
        .correlate(Submission)
        .scalar_subquery()
    )
    total = func.count(Submission.id).over().label("total")
    rows = session.execute(
        select(
            Submission.id,
            Submission.child_id,
            Child.name,
            pending_items.label("pending_items"),
            total,
        )
        .join(Child, Child.id == Submission.child_id)
        .where(
            Submission.household_id == user.household_id,
            Child.household_id == user.household_id,
            Submission.status == SubmissionStatus.PENDING,
        )
        .order_by(Submission.id.asc())
        .limit(_SAMPLE_LIMIT)
    ).all()
    return TodaySectionOk(
        count=int(rows[0].total) if rows else 0,
        samples=[
            TodaySample(id=row.id, label=row.name, child_id=row.child_id, count=int(row.pending_items))
            for row in rows
        ],
    )


def _latest_completion_maps(
    session: Session,
    household_id: int,
    chore_ids: list[int],
) -> tuple[dict[tuple[int, int], date], dict[int, date]]:
    if not chore_ids:
        return {}, {}
    rows = session.execute(
        select(
            CompletionRecord.chore_id,
            CompletionRecord.child_id,
            func.max(CompletionRecord.date),
        )
        .where(
            CompletionRecord.household_id == household_id,
            CompletionRecord.chore_id.in_(chore_ids),
            CompletionRecord.status == CompletionStatus.APPROVED,
        )
        .group_by(CompletionRecord.chore_id, CompletionRecord.child_id)
    ).all()
    per_child = {(int(chore_id), int(child_id)): completed_on for chore_id, child_id, completed_on in rows}
    shared: dict[int, date] = {}
    for chore_id, _child_id, completed_on in rows:
        if completed_on is not None and (chore_id not in shared or completed_on > shared[chore_id]):
            shared[int(chore_id)] = completed_on
    return per_child, shared


def _due_counts_by_child(session: Session, household_id: int, target_date: date) -> list[tuple[Child, int]]:
    children = list(
        session.scalars(
            select(Child)
            .where(Child.household_id == household_id, Child.active.is_(True))
            .order_by(Child.id.asc())
        )
    )
    chores = list(
        session.scalars(
            select(Chore)
            .where(
                Chore.household_id == household_id,
                Chore.owner_user_id.is_(None),
                Chore.archived_at.is_(None),
                Chore.start_date <= target_date,
                or_(Chore.expires_at.is_(None), Chore.expires_at >= target_date),
            )
            .order_by(Chore.id.asc())
        )
    )
    if not children or not chores:
        return [(child, 0) for child in children]

    chore_ids = [chore.id for chore in chores]
    allowed: dict[int, set[int]] = defaultdict(set)
    for chore_id, child_id in session.execute(
        select(ChoreAllowedChild.chore_id, ChoreAllowedChild.child_id).where(
            ChoreAllowedChild.chore_id.in_(chore_ids)
        )
    ):
        allowed[int(chore_id)].add(int(child_id))

    rotation_members: dict[int, list[int]] = defaultdict(list)
    for chore_id, child_id in session.execute(
        select(ChoreRotationMember.chore_id, ChoreRotationMember.child_id)
        .where(ChoreRotationMember.chore_id.in_(chore_ids))
        .order_by(ChoreRotationMember.chore_id.asc(), ChoreRotationMember.position.asc())
    ):
        rotation_members[int(chore_id)].append(int(child_id))
    rotation_positions = dict(
        session.execute(
            select(ChoreRotationState.chore_id, ChoreRotationState.current_position).where(
                ChoreRotationState.chore_id.in_(chore_ids)
            )
        ).all()
    )
    latest_per_child, latest_shared = _latest_completion_maps(session, household_id, chore_ids)

    occurrences: dict[tuple[int, int], date] = {}
    for child in children:
        for chore in chores:
            if allowed[chore.id] and child.id not in allowed[chore.id]:
                continue
            latest = (
                latest_per_child.get((chore.id, child.id))
                if chore.completion_mode == CompletionMode.PER_CHILD
                else latest_shared.get(chore.id)
            )
            occurrence = scheduled_occurrence_from_latest_completion(chore, target_date, latest)
            if occurrence is None:
                continue
            if chore.assignment_mode == AssignmentMode.ROTATING and rotation_assignee_id(
                chore,
                occurrence,
                rotation_members[chore.id],
                int(rotation_positions.get(chore.id, 0)),
            ) != child.id:
                continue
            if chore.timeout_days is not None and target_date > occurrence + timedelta(days=chore.timeout_days):
                continue
            occurrences[(child.id, chore.id)] = occurrence

    if not occurrences:
        return [(child, 0) for child in children]

    occurrence_dates = set(occurrences.values())
    approved_per_child: set[tuple[int, int, date]] = set()
    approved_shared: set[tuple[int, date]] = set()
    for chore_id, child_id, completed_on in session.execute(
        select(CompletionRecord.chore_id, CompletionRecord.child_id, CompletionRecord.date).where(
            CompletionRecord.household_id == household_id,
            CompletionRecord.chore_id.in_(chore_ids),
            CompletionRecord.date.in_(occurrence_dates),
            CompletionRecord.status == CompletionStatus.APPROVED,
        )
    ):
        approved_per_child.add((int(chore_id), int(child_id), completed_on))
        approved_shared.add((int(chore_id), completed_on))

    pending: dict[int, list[tuple[int, date]]] = defaultdict(list)
    for chore_id, child_id, for_date in session.execute(
        select(SubmissionItem.chore_id, Submission.child_id, Submission.for_date)
        .join(Submission, Submission.id == SubmissionItem.submission_id)
        .where(
            Submission.household_id == household_id,
            Submission.status == SubmissionStatus.PENDING,
            SubmissionItem.status == SubmissionStatus.PENDING,
            SubmissionItem.chore_id.in_(chore_ids),
        )
    ):
        pending[int(chore_id)].append((int(child_id), for_date))

    chore_map = {chore.id: chore for chore in chores}
    counts = {child.id: 0 for child in children}
    for (child_id, chore_id), occurrence in occurrences.items():
        chore = chore_map[chore_id]
        if chore.completion_mode == CompletionMode.PER_CHILD:
            if (chore_id, child_id, occurrence) in approved_per_child:
                continue
        elif (chore_id, occurrence) in approved_shared:
            continue

        has_pending = False
        for pending_child_id, submitted_for in pending[chore_id]:
            if chore.completion_mode == CompletionMode.PER_CHILD and pending_child_id != child_id:
                continue
            latest = (
                latest_per_child.get((chore_id, pending_child_id))
                if chore.completion_mode == CompletionMode.PER_CHILD
                else latest_shared.get(chore_id)
            )
            if scheduled_occurrence_from_latest_completion(chore, submitted_for, latest) == occurrence:
                has_pending = True
                break
        if not has_pending:
            counts[child_id] += 1
    return [(child, counts[child.id]) for child in children]


def _due_section(session: Session, user: User, target_date: date) -> TodaySectionOk:
    rows = _due_counts_by_child(session, user.household_id, target_date)
    due_rows = [(child, count) for child, count in rows if count > 0]
    return TodaySectionOk(
        count=sum(count for _child, count in rows),
        samples=[
            TodaySample(id=child.id, label=child.name, child_id=child.id, count=count)
            for child, count in due_rows[:_SAMPLE_LIMIT]
        ],
    )


def _homeschool_section(session: Session, user: User, target_date: date) -> TodaySectionOk:
    total = func.count(Child.id).over().label("total")
    rows = list(
        session.execute(
            select(Child.id, Child.name, total)
            .where(
                Child.household_id == user.household_id,
                Child.active.is_(True),
                select(HomeschoolSubject.id)
                .where(
                    HomeschoolSubject.household_id == user.household_id,
                    HomeschoolSubject.active.is_(True),
                )
                .exists(),
                ~select(HomeschoolAttendance.id)
                .where(
                    HomeschoolAttendance.household_id == user.household_id,
                    HomeschoolAttendance.child_id == Child.id,
                    HomeschoolAttendance.date == target_date,
                )
                .exists(),
            )
            .order_by(Child.id.asc())
            .limit(_SAMPLE_LIMIT)
        )
    )
    return TodaySectionOk(
        count=int(rows[0].total) if rows else 0,
        samples=[TodaySample(id=row.id, label=row.name, child_id=row.id, count=1) for row in rows],
    )


def _inbox_section(
    session: Session,
    user: User,
    now: datetime,
    visible_module_keys: set[str],
) -> TodaySectionOk:
    if not visible_module_keys:
        return TodaySectionOk(count=0, samples=[])
    database_now = now.astimezone(UTC).replace(tzinfo=None)
    total = func.count(Notification.id).over().label("total")
    rows = list(
        session.execute(
            select(Notification.id, Notification.title, Notification.child_id, total)
            .where(
                Notification.user_id == user.id,
                Notification.household_id == user.household_id,
                Notification.module_key.in_(visible_module_keys),
                Notification.in_app_visible.is_(True),
                Notification.read_at.is_(None),
                or_(Notification.expires_at.is_(None), Notification.expires_at > database_now),
            )
            .order_by(Notification.created_at.desc(), Notification.id.desc())
            .limit(_SAMPLE_LIMIT)
        )
    )
    return TodaySectionOk(
        count=int(rows[0].total) if rows else 0,
        samples=[
            TodaySample(id=row.id, label=row.title, child_id=row.child_id, count=1)
            for row in rows
        ],
    )


def build_parent_today(
    session: Session,
    user: User,
    requested_section: TodaySectionKey | None,
    *,
    now: datetime | None = None,
) -> ParentToday:
    current = now or utc_now()
    try:
        household = session.get(Household, user.household_id)
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(
            "parent_today.household_load_failed exception_type=%s",
            type(exc).__name__,
        )
        raise _ParentTodayLoadError("Parent Today household unavailable.") from None
    if household is None:
        raise HTTPException(status_code=403, detail="Forbidden.")
    try:
        target_date, next_day_at = _household_clock(household, current)
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(
            "parent_today.household_clock_failed exception_type=%s",
            type(exc).__name__,
        )
        raise _ParentTodayLoadError("Parent Today household unavailable.") from None
    try:
        visible_module_keys = set(
            module_keys(
                _module_service.list_effective_modules(
                    session,
                    user,
                    read_only=True,
                )
            )
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(
            "parent_today.module_visibility_load_failed exception_type=%s",
            type(exc).__name__,
        )
        raise _ParentTodayLoadError("Parent Today permissions unavailable.") from None
    requested = set(TodaySectionKey) if requested_section is None else {requested_section}
    chores_allowed = MODULE_CHORES in visible_module_keys
    authorized = {
        TodaySectionKey.APPROVALS: chores_allowed,
        TodaySectionKey.DUE: chores_allowed,
        TodaySectionKey.HOMESCHOOL: MODULE_HOMESCHOOL in visible_module_keys,
        TodaySectionKey.INBOX: True,
    }

    builders = {
        TodaySectionKey.APPROVALS: lambda: _approvals_section(session, user),
        TodaySectionKey.DUE: lambda: _due_section(session, user, target_date),
        TodaySectionKey.HOMESCHOOL: lambda: _homeschool_section(session, user, target_date),
        TodaySectionKey.INBOX: lambda: _inbox_section(
            session,
            user,
            current,
            visible_module_keys,
        ),
    }
    sections = {}
    for key in TodaySectionKey:
        if key not in requested or not authorized[key]:
            continue
        try:
            sections[key] = builders[key]()
        except HTTPException:
            raise
        except Exception as exc:
            logger.error(
                "parent_today.section_unavailable section=%s exception_type=%s",
                key.value,
                type(exc).__name__,
            )
            sections[key] = TodaySectionUnavailable()

    include_household = chores_allowed and (
        requested_section is None or requested_section == TodaySectionKey.DUE
    )
    summary = None
    if include_household:
        try:
            summary = _household_summary(session, user.household_id)
        except HTTPException:
            raise
        except Exception as exc:
            logger.error(
                "parent_today.household_summary_unavailable exception_type=%s",
                type(exc).__name__,
            )
    return ParentToday(
        date=target_date.isoformat(),
        timezone=household.timezone,
        next_day_at=next_day_at,
        sections=sections,
        household=summary,
    )


__all__ = ["build_parent_today", "utc_now"]
