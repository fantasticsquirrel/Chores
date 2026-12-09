"""Submission approval, reward, status, and review behavior."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from collections.abc import Sequence

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import (
    Child,
    Chore,
    CompletionRecord,
    Submission,
    SubmissionItem,
    Transaction,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    CompletionStatus,
    SubmissionStatus,
    TransactionType,
)
from app.schemas.workflow import (
    SubmissionReviewItemResponse,
    SubmissionReviewResponse,
)
from app.services.chores.eligibility import has_approved_completion_for_occurrence
from app.services.chores.rotation import is_child_rotation_assignee
from app.services.chores.scheduling import scheduled_occurrence_for_target
from app.services.keyset_pagination import InvalidCursor, decode_cursor, encode_cursor


@dataclass(frozen=True)
class SubmissionPage:
    rows: list[Submission]
    next_cursor: str | None


def approval_occurrence_or_409(
    session: Session,
    submission: Submission,
    chore: Chore,
) -> date:
    child = session.get(Child, submission.child_id)
    if child is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Child not found for submission.",
        )

    occurrence_date = scheduled_occurrence_for_target(
        session,
        chore,
        child,
        submission.for_date,
    )
    if occurrence_date is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Chore is no longer eligible for this date.",
        )

    if (
        chore.assignment_mode == AssignmentMode.ROTATING
        and not is_child_rotation_assignee(
            session,
            chore,
            child.id,
            occurrence_date,
        )
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Chore is no longer assigned to this child.",
        )

    if (
        chore.timeout_days is not None
        and submission.for_date
        > occurrence_date + timedelta(days=chore.timeout_days)
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Submission window has closed.",
        )

    if has_approved_completion_for_occurrence(
        session,
        chore,
        child,
        occurrence_date,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Chore already has an approved completion.",
        )

    return occurrence_date


def _occurrence_key(
    submission: Submission,
    chore: Chore,
    occurrence_date: date,
) -> str:
    if chore.completion_mode == CompletionMode.SHARED:
        scope = f"household:{submission.household_id}"
    else:
        scope = f"child:{submission.child_id}"
    return f"{scope}:chore:{chore.id}:date:{occurrence_date.isoformat()}"


def record_approved_occurrence(
    session: Session,
    *,
    submission: Submission,
    chore: Chore,
    occurrence_date: date,
) -> CompletionRecord:
    """Atomically establish the canonical occurrence and any linked reward."""
    completion = CompletionRecord(
        household_id=submission.household_id,
        child_id=submission.child_id,
        chore_id=chore.id,
        occurrence_key=_occurrence_key(submission, chore, occurrence_date),
        date=occurrence_date,
        status=CompletionStatus.APPROVED,
    )
    session.add(completion)
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Chore occurrence was already approved.",
        ) from exc

    if chore.reward_cents != 0:
        session.add(
            Transaction(
                household_id=submission.household_id,
                child_id=submission.child_id,
                completion_record_id=completion.id,
                amount_cents=chore.reward_cents,
                type=TransactionType.CHORE_APPROVAL,
            )
        )
    return completion


def serialize_submission_review(
    session: Session,
    submission: Submission,
) -> SubmissionReviewResponse:
    return serialize_submission_reviews(session, [submission])[0]


def serialize_submission_reviews(
    session: Session,
    submissions: Sequence[Submission],
) -> list[SubmissionReviewResponse]:
    if not submissions:
        return []
    child_ids = sorted({submission.child_id for submission in submissions})
    children = {
        child.id: child
        for child in session.scalars(select(Child).where(Child.id.in_(child_ids))).all()
    }
    missing_child = next(
        (submission.child_id for submission in submissions if submission.child_id not in children),
        None,
    )
    if missing_child is not None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Child not found for submission.",
        )

    submission_ids = [submission.id for submission in submissions]
    items_by_submission: dict[int, list[SubmissionReviewItemResponse]] = {
        submission_id: [] for submission_id in submission_ids
    }
    item_rows = session.execute(
        select(SubmissionItem, Chore)
        .join(Chore, Chore.id == SubmissionItem.chore_id)
        .where(SubmissionItem.submission_id.in_(submission_ids))
        .order_by(SubmissionItem.submission_id, SubmissionItem.id)
    ).all()
    for item, chore in item_rows:
        items_by_submission[item.submission_id].append(
            SubmissionReviewItemResponse(
                id=item.id,
                chore_id=item.chore_id,
                chore_name=chore.name,
                chore_reward_cents=chore.reward_cents,
                status=item.status,
            )
        )

    return [
        SubmissionReviewResponse(
            id=submission.id,
            child_id=submission.child_id,
            child_name=children[submission.child_id].name,
            for_date=submission.for_date,
            status=submission.status,
            items=items_by_submission[submission.id],
        )
        for submission in submissions
    ]


def page_household_submissions(
    session: Session,
    household_id: int,
    *,
    status_filter: SubmissionStatus | None,
    cursor: str | None,
    limit: int,
) -> SubmissionPage:
    scope = {
        "endpoint": "submissions",
        "household_id": household_id,
        "status": status_filter.value if status_filter is not None else None,
    }
    stmt = select(Submission.id).where(Submission.household_id == household_id)
    if status_filter is not None:
        stmt = stmt.where(Submission.status == status_filter)
    if cursor is not None:
        key = decode_cursor(cursor, scope=scope, key_length=1)
        if not isinstance(key[0], int) or key[0] <= 0:
            raise InvalidCursor("Invalid cursor.")
        stmt = stmt.where(Submission.id > key[0])
    keys = list(session.scalars(stmt.order_by(Submission.id.asc()).limit(limit + 1)).all())
    page_ids = keys[:limit]
    rows = list(
        session.scalars(
            select(Submission)
            .where(Submission.id.in_(page_ids))
            .order_by(Submission.id.asc())
        ).all()
    )
    next_cursor = None
    if len(keys) > limit and page_ids:
        next_cursor = encode_cursor(scope=scope, key=[page_ids[-1]])
    return SubmissionPage(rows=rows, next_cursor=next_cursor)


def derive_submission_status(items: list[SubmissionItem]) -> SubmissionStatus:
    if any(item.status == SubmissionStatus.PENDING for item in items):
        return SubmissionStatus.PENDING
    if any(item.status == SubmissionStatus.APPROVED for item in items):
        return SubmissionStatus.APPROVED
    return SubmissionStatus.REJECTED

__all__ = [
    "approval_occurrence_or_409",
    "derive_submission_status",
    "record_approved_occurrence",
    "serialize_submission_review",
    "serialize_submission_reviews",
    "page_household_submissions",
]
