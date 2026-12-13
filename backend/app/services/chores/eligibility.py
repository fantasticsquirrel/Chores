from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from fastapi import HTTPException, status
from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session

from app.models import (
    Child,
    Chore,
    ChoreAllowedChild,
    ChoreRotationMember,
    ChoreRotationState,
    CompletionRecord,
    Submission,
    SubmissionItem,
    User,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    CompletionStatus,
    ScheduleMode,
    SubmissionStatus,
    UserRole,
)
from app.schemas.workflow import EligibleChoreResponse
from app.services.chores.rotation import rotation_assignee
from app.services.chores.scheduling import occurrence_for_date


def resolve_active_child(session: Session, user: User, child_id: int | None) -> Child:
    if user.role == UserRole.CHILD:
        if user.child_id is None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden.")
        if child_id is not None and child_id != user.child_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden.")
        child_id = user.child_id

    if child_id is not None:
        child = session.get(Child, child_id)
        if child is None or not child.active or child.household_id != user.household_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active child not found.")
        return child

    child = session.scalars(
        select(Child)
        .where(Child.household_id == user.household_id, Child.active.is_(True))
        .order_by(Child.id.asc())
    ).first()
    if child is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active child not found.")
    return child


def eligible_chores_for_child(
    session: Session, child: Child, target_date: date
) -> list[EligibleChoreResponse]:
    # For ordinary schedules an occurrence always falls on the requested day.
    # A cooldown completed that day cannot be due again until a later day.
    restricted = exists().where(ChoreAllowedChild.chore_id == Chore.id)
    allowed = exists().where(ChoreAllowedChild.chore_id == Chore.id, ChoreAllowedChild.child_id == child.id)
    completed = exists().where(
        CompletionRecord.chore_id == Chore.id,
        CompletionRecord.household_id == child.household_id,
        CompletionRecord.date == target_date,
        CompletionRecord.status == CompletionStatus.APPROVED,
        or_(Chore.completion_mode == CompletionMode.SHARED, CompletionRecord.child_id == child.id),
    )
    chores = session.scalars(
        select(Chore)
        .where(
            Chore.household_id == child.household_id,
            Chore.owner_user_id.is_(None),
            Chore.archived_at.is_(None),
            Chore.start_date <= target_date,
            or_(Chore.expires_at.is_(None), Chore.expires_at >= target_date),
            ~restricted | allowed,
            ~completed,
        )
        .order_by(Chore.id)
    ).all()
    if not chores:
        return []

    latest = (
        _latest_completions(session, child)
        if any(c.schedule_mode == ScheduleMode.AFTER_COMPLETION for c in chores)
        else {}
    )
    pending = _pending_dates(session, child, target_date)
    rotations = (
        _rotations(session, child.household_id)
        if any(c.assignment_mode == AssignmentMode.ROTATING for c in chores)
        else {}
    )

    results: list[EligibleChoreResponse] = []
    for chore in chores:
        last = latest.get(chore.id)
        occurrence_date = occurrence_for_date(chore, target_date, last)
        if occurrence_date is None:
            continue
        if chore.assignment_mode == AssignmentMode.ROTATING:
            members, position = rotations.get(chore.id, ([], 0))
            if rotation_assignee(chore, occurrence_date, members, position) != child.id:
                continue

        # A submission made on a later date may still refer to this cooldown.
        if any(occurrence_for_date(chore, day, last) == occurrence_date for day in pending.get(chore.id, ())):
            continue

        expires_on: date | None = None
        if chore.timeout_days is not None:
            expires_on = occurrence_date + timedelta(days=chore.timeout_days)
            if target_date > expires_on:
                continue

        results.append(
            EligibleChoreResponse(
                chore_id=chore.id,
                name=chore.name,
                reward_cents=chore.reward_cents,
                occurrence_date=occurrence_date,
                expires_on=expires_on,
            )
        )

    return results


def _latest_completions(session: Session, child: Child) -> dict[int, date]:
    rows = session.execute(
        select(CompletionRecord.chore_id, func.max(CompletionRecord.date))
        .join(Chore, Chore.id == CompletionRecord.chore_id)
        .where(
            Chore.household_id == child.household_id,
            Chore.schedule_mode == ScheduleMode.AFTER_COMPLETION,
            CompletionRecord.household_id == child.household_id,
            CompletionRecord.status == CompletionStatus.APPROVED,
            or_(Chore.completion_mode == CompletionMode.SHARED, CompletionRecord.child_id == child.id),
        )
        .group_by(CompletionRecord.chore_id)
    )
    return {chore_id: day for chore_id, day in rows}


def _pending_dates(session: Session, child: Child, target_date: date) -> dict[int, list[date]]:
    rows = session.execute(
        select(SubmissionItem.chore_id, Submission.for_date)
        .join(Submission, Submission.id == SubmissionItem.submission_id)
        .join(Chore, Chore.id == SubmissionItem.chore_id)
        .where(
            Chore.household_id == child.household_id,
            Submission.household_id == child.household_id,
            Submission.status == SubmissionStatus.PENDING,
            SubmissionItem.status == SubmissionStatus.PENDING,
            or_(Chore.completion_mode == CompletionMode.SHARED, Submission.child_id == child.id),
            or_(Chore.schedule_mode == ScheduleMode.AFTER_COMPLETION, Submission.for_date == target_date),
        )
    )
    dates = defaultdict(list)
    for chore_id, day in rows:
        dates[chore_id].append(day)
    return dates


def _rotations(session: Session, household_id: int) -> dict[int, tuple[list[int], int]]:
    rows = session.execute(
        select(
            ChoreRotationMember.chore_id, ChoreRotationMember.child_id, ChoreRotationState.current_position
        )
        .join(Chore, Chore.id == ChoreRotationMember.chore_id)
        .outerjoin(ChoreRotationState, ChoreRotationState.chore_id == Chore.id)
        .where(Chore.household_id == household_id, Chore.assignment_mode == AssignmentMode.ROTATING)
        .order_by(ChoreRotationMember.chore_id, ChoreRotationMember.position)
    )
    rotations: dict[int, tuple[list[int], int]] = {}
    for chore_id, member_id, position in rows:
        members, _ = rotations.setdefault(chore_id, ([], position or 0))
        members.append(member_id)
    return rotations


def has_approved_completion_for_occurrence(
    session: Session, chore: Chore, child: Child, occurrence_date: date
) -> bool:
    # Approval needs a fresh read, independent of any earlier list request.
    query = exists().where(
        CompletionRecord.household_id == child.household_id,
        CompletionRecord.chore_id == chore.id,
        CompletionRecord.date == occurrence_date,
        CompletionRecord.status == CompletionStatus.APPROVED,
    )
    if chore.completion_mode == CompletionMode.PER_CHILD:
        query = query.where(CompletionRecord.child_id == child.id)
    return bool(session.scalar(select(query)))


__all__ = ["eligible_chores_for_child", "has_approved_completion_for_occurrence", "resolve_active_child"]
