"""Bounded, side-effect-free Chores projections.

This module intentionally does not call the eligibility service: eligibility
reads may be invoked one child/day at a time and Calendar must never advance a
rotation or otherwise mutate Chores while rendering a range.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Collection
from dataclasses import dataclass
from datetime import date, timedelta
from types import SimpleNamespace
from urllib.parse import urlencode

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.chores import (
    Chore,
    ChoreAllowedChild,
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
    SubmissionStatus,
)
from app.models.identity import Child
from app.schemas.calendar_layers import CalendarLayerItem, DisplayChoreDayCount
from app.services.chores.rotation import rotation_assignee
from app.services.chores.scheduling import occurrence_for_date


class LayerProjectionIncomplete(RuntimeError):
    """The safe bounded query could not produce complete aggregate counts."""


@dataclass(frozen=True)
class _Chore:
    id: int
    owner_user_id: int | None
    name: str
    start_date: date
    expires_at: date | None
    timeout_days: int | None
    schedule_mode: ScheduleMode
    schedule_interval: int | None
    schedule_unit: object | None
    completion_mode: CompletionMode
    assignment_mode: AssignmentMode


def _definitions(
    session: Session,
    *,
    household_id: int,
    end: date,
    viewer_user_id: int | None,
    include_parent_tasks: bool,
    limit: int,
) -> tuple[list[_Chore], bool]:
    owner_scope = Chore.owner_user_id.is_(None)
    if include_parent_tasks and viewer_user_id is not None:
        owner_scope = or_(owner_scope, Chore.owner_user_id == viewer_user_id)
    rows = list(
        session.execute(
            select(
                Chore.id,
                Chore.owner_user_id,
                Chore.name,
                Chore.start_date,
                Chore.expires_at,
                Chore.timeout_days,
                Chore.schedule_mode,
                Chore.schedule_interval,
                Chore.schedule_unit,
                Chore.completion_mode,
                Chore.assignment_mode,
            )
            .where(
                Chore.household_id == household_id,
                Chore.archived_at.is_(None),
                Chore.start_date < end,
                owner_scope,
            )
            .order_by(Chore.id)
            .limit(limit + 1)
        )
    )
    return ([_Chore(*row) for row in rows[:limit]], len(rows) <= limit)


def _occurrences(
    chore: _Chore,
    start: date,
    end: date,
    latest: date | None,
    completed_dates: Collection[date] = (),
) -> list[date]:
    if chore.schedule_mode in {ScheduleMode.NONE, ScheduleMode.ONCE}:
        candidates = [chore.start_date]
    elif chore.schedule_mode == ScheduleMode.AFTER_COMPLETION:
        probe = end - timedelta(days=1)
        due = occurrence_for_date(SimpleNamespace(**chore.__dict__), probe, latest)
        candidates = [*completed_dates, *([due] if due is not None else [])]
    else:
        candidates = []
        day = max(start, chore.start_date)
        while day < end:
            occurrence = occurrence_for_date(SimpleNamespace(**chore.__dict__), day, latest)
            if occurrence == day:
                candidates.append(day)
            day += timedelta(days=1)
    return [
        day
        for day in sorted(set(candidates))
        if start <= day < end
        and (chore.expires_at is None or day <= chore.expires_at)
    ]


def _latest_completions(
    session: Session, chore_ids: list[int], household_id: int, end: date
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
            CompletionRecord.date < end,
        )
        .group_by(CompletionRecord.chore_id, CompletionRecord.child_id)
    )
    per_child: dict[tuple[int, int], date] = {}
    shared: dict[int, date] = {}
    for chore_id, child_id, latest in rows:
        per_child[(chore_id, child_id)] = latest
        if chore_id not in shared or latest > shared[chore_id]:
            shared[chore_id] = latest
    return per_child, shared


def _latest_parent_completions(
    session: Session, chore_ids: list[int], household_id: int, end: date
) -> dict[tuple[int, int], date]:
    if not chore_ids:
        return {}
    rows = session.execute(
        select(
            ParentChoreCompletion.chore_id,
            ParentChoreCompletion.user_id,
            func.max(ParentChoreCompletion.date),
        )
        .where(
            ParentChoreCompletion.household_id == household_id,
            ParentChoreCompletion.chore_id.in_(chore_ids),
            ParentChoreCompletion.date < end,
        )
        .group_by(ParentChoreCompletion.chore_id, ParentChoreCompletion.user_id)
    )
    return {(chore_id, user_id): latest for chore_id, user_id, latest in rows}


def project_chores(
    session: Session,
    *,
    household_id: int,
    start: date,
    end: date,
    child_ids: Collection[int],
    format_child_member_id: Callable[[int], str],
    format_user_member_id: Callable[[int], str],
    viewer_user_id: int | None,
    viewer_child_id: int | None,
    include_parent_tasks: bool,
    include_completed: bool,
    limit: int,
) -> tuple[list[CalendarLayerItem], bool]:
    selected_children = sorted(set(child_ids))
    chores, complete = _definitions(
        session,
        household_id=household_id,
        end=end,
        viewer_user_id=viewer_user_id,
        include_parent_tasks=include_parent_tasks,
        limit=limit,
    )
    if not chores:
        return [], complete
    chore_ids = [chore.id for chore in chores]

    household_children = set(
        session.scalars(
            select(Child.id).where(
                Child.household_id == household_id,
                Child.active.is_(True),
            )
        )
    )
    active_children = household_children.intersection(selected_children)
    allowed: dict[int, list[int]] = defaultdict(list)
    for chore_id, child_id in session.execute(
        select(ChoreAllowedChild.chore_id, ChoreAllowedChild.child_id)
        .where(
            ChoreAllowedChild.chore_id.in_(chore_ids),
            ChoreAllowedChild.child_id.in_(active_children or {-1}),
        )
        .order_by(ChoreAllowedChild.chore_id, ChoreAllowedChild.child_id)
    ):
        allowed[chore_id].append(child_id)
    restricted = set(
        session.scalars(
            select(ChoreAllowedChild.chore_id)
            .where(ChoreAllowedChild.chore_id.in_(chore_ids))
            .distinct()
        )
    )

    rotations: dict[int, tuple[list[int], int]] = {}
    for chore_id, child_id, current_position in session.execute(
        select(
            ChoreRotationMember.chore_id,
            ChoreRotationMember.child_id,
            ChoreRotationState.current_position,
        )
        .outerjoin(
            ChoreRotationState,
            ChoreRotationState.chore_id == ChoreRotationMember.chore_id,
        )
        .where(
            ChoreRotationMember.chore_id.in_(chore_ids),
            ChoreRotationMember.child_id.in_(household_children or {-1}),
        )
        .order_by(ChoreRotationMember.chore_id, ChoreRotationMember.position)
    ):
        members, _ = rotations.setdefault(chore_id, ([], current_position or 0))
        members.append(child_id)

    per_child_latest, shared_latest = _latest_completions(
        session, chore_ids, household_id, end
    )
    completed = set(
        session.execute(
            select(CompletionRecord.chore_id, CompletionRecord.child_id, CompletionRecord.date)
            .where(
                CompletionRecord.household_id == household_id,
                CompletionRecord.chore_id.in_(chore_ids),
                CompletionRecord.status == CompletionStatus.APPROVED,
                CompletionRecord.date >= start,
                CompletionRecord.date < end,
            )
        )
    )
    shared_completed = {(chore_id, day) for chore_id, _child_id, day in completed}
    pending: dict[int, list[tuple[int, date]]] = defaultdict(list)
    for chore_id, child_id, submitted_for in session.execute(
        select(SubmissionItem.chore_id, Submission.child_id, Submission.for_date)
        .join(Submission, Submission.id == SubmissionItem.submission_id)
        .where(
            Submission.household_id == household_id,
            SubmissionItem.chore_id.in_(chore_ids),
            Submission.status == SubmissionStatus.PENDING,
            SubmissionItem.status == SubmissionStatus.PENDING,
        )
    ):
        pending[chore_id].append((child_id, submitted_for))
    parent_completed = set(
        session.execute(
            select(
                ParentChoreCompletion.chore_id,
                ParentChoreCompletion.user_id,
                ParentChoreCompletion.date,
            ).where(
                ParentChoreCompletion.household_id == household_id,
                ParentChoreCompletion.chore_id.in_(chore_ids),
                ParentChoreCompletion.date >= start,
                ParentChoreCompletion.date < end,
            )
        )
    )
    parent_latest = _latest_parent_completions(
        session,
        [chore.id for chore in chores if chore.owner_user_id is not None],
        household_id,
        end,
    )

    items: list[CalendarLayerItem] = []
    for chore in chores:
        if chore.owner_user_id is not None:
            if chore.owner_user_id != viewer_user_id:
                continue
            latest = parent_latest.get((chore.id, chore.owner_user_id))
            actual_dates = {
                day
                for chore_id, user_id, day in parent_completed
                if chore_id == chore.id and user_id == chore.owner_user_id
            }
            for occurrence in _occurrences(
                chore,
                start,
                end,
                latest,
                actual_dates if include_completed else (),
            ):
                is_complete = (chore.id, chore.owner_user_id, occurrence) in parent_completed
                if is_complete and not include_completed:
                    continue
                items.append(
                    CalendarLayerItem(
                        id=f"chore:{chore.id}:user:{chore.owner_user_id}:{occurrence.isoformat()}",
                        layer="chores",
                        date=occurrence,
                        end_date_exclusive=occurrence + timedelta(days=1),
                        title=chore.name,
                        member_ids=[format_user_member_id(chore.owner_user_id)],
                        status="completed" if is_complete else "assigned",
                        href="/parent/chores?" + urlencode(
                            {"chore_id": chore.id, "date": occurrence.isoformat()}
                        ),
                    )
                )
            continue

        candidates = allowed[chore.id] if chore.id in restricted else sorted(active_children)
        if viewer_child_id is not None:
            candidates = [child for child in candidates if child == viewer_child_id]
        if not candidates:
            continue

        if chore.completion_mode == CompletionMode.SHARED:
            latest_values = [shared_latest.get(chore.id)]
            candidate_groups = [candidates]
        else:
            latest_values = [per_child_latest.get((chore.id, child_id)) for child_id in candidates]
            candidate_groups = [[child_id] for child_id in candidates]

        for group, latest in zip(candidate_groups, latest_values, strict=True):
            actual_dates = {
                day
                for chore_id, child_id, day in completed
                if chore_id == chore.id
                and (
                    chore.completion_mode == CompletionMode.SHARED
                    or child_id in group
                )
            }
            for occurrence in _occurrences(
                chore,
                start,
                end,
                latest,
                actual_dates if include_completed else (),
            ):
                assigned = group
                completed_children = [
                    child_id
                    for child_id in group
                    if (chore.id, child_id, occurrence) in completed
                ]
                is_complete = bool(completed_children)
                if chore.assignment_mode == AssignmentMode.ROTATING:
                    if is_complete:
                        assigned = completed_children
                    else:
                        members, position = rotations.get(chore.id, ([], 0))
                        assignee = rotation_assignee(
                            SimpleNamespace(**chore.__dict__), occurrence, members, position
                        )
                        assigned = [assignee] if assignee in group else []
                if not assigned:
                    continue
                is_complete = is_complete or (
                    chore.completion_mode == CompletionMode.SHARED
                    and (chore.id, occurrence) in shared_completed
                )
                is_pending = any(
                    (chore.completion_mode == CompletionMode.SHARED or child_id in assigned)
                    and occurrence_for_date(
                        SimpleNamespace(**chore.__dict__), submitted_for, latest
                    )
                    == occurrence
                    for child_id, submitted_for in pending[chore.id]
                )
                if is_complete and not include_completed:
                    continue
                status = "completed" if is_complete else "awaiting_review" if is_pending else "assigned"
                visible_members = assigned
                if viewer_child_id is not None:
                    visible_members = [viewer_child_id]
                items.append(
                    CalendarLayerItem(
                        id=(
                            f"chore:{chore.id}:shared:{occurrence.isoformat()}"
                            if chore.completion_mode == CompletionMode.SHARED
                            else f"chore:{chore.id}:child:{assigned[0]}:{occurrence.isoformat()}"
                        ),
                        layer="chores",
                        date=occurrence,
                        end_date_exclusive=occurrence + timedelta(days=1),
                        title=chore.name,
                        member_ids=[format_child_member_id(child_id) for child_id in visible_members],
                        status=status,
                        href=(
                            "/child/today?" if viewer_child_id is not None else "/parent/chores?"
                        )
                        + urlencode({"date": occurrence.isoformat(), "chore_id": chore.id}),
                        projected=(
                            True
                            if chore.schedule_mode == ScheduleMode.AFTER_COMPLETION
                            and latest is not None
                            and not is_complete
                            else None
                        ),
                    )
                )
                if len(items) > limit:
                    complete = False
                    break
            if len(items) > limit:
                break
        if len(items) > limit:
            break

    items.sort(key=lambda item: (item.date, item.title.casefold(), item.id))
    return items[:limit], complete and len(items) <= limit


def chore_counts_for_display(
    session: Session,
    *,
    household_id: int,
    start: date,
    end: date,
    allowed_child_ids: Collection[int] | None,
    include_completed: bool = False,
    limit: int = 500,
) -> tuple[DisplayChoreDayCount, ...]:
    if not 1 <= limit <= 500 or end <= start or (end - start).days > 62:
        raise ValueError("Display chore range or limit is invalid.")
    active_ids = set(
        session.scalars(
            select(Child.id).where(
                Child.household_id == household_id,
                Child.active.is_(True),
            )
        )
    )
    if allowed_child_ids is not None:
        requested = set(allowed_child_ids)
        if not requested.issubset(active_ids):
            raise ValueError("Display child scope is invalid.")
        active_ids &= requested
    items, complete = project_chores(
        session,
        household_id=household_id,
        start=start,
        end=end,
        child_ids=active_ids,
        format_child_member_id=lambda value: f"child:{value}",
        format_user_member_id=lambda value: f"user:{value}",
        viewer_user_id=None,
        viewer_child_id=None,
        include_parent_tasks=False,
        include_completed=include_completed,
        limit=limit,
    )
    if not complete:
        raise LayerProjectionIncomplete("Display chore projection exceeded its safe limit.")
    counts: dict[date, int] = defaultdict(int)
    for item in items:
        counts[item.date] += 1
    return tuple(
        DisplayChoreDayCount(date=day, count=counts[day]) for day in sorted(counts)
    )


__all__ = ["LayerProjectionIncomplete", "chore_counts_for_display", "project_chores"]
