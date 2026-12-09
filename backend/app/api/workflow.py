from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from sqlalchemy import Select, and_, exists, or_, select
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_module_access
from app.models import (
    Child,
    Chore,
    ChoreAllowedChild,
    ChoreRotationMember,
    ChoreRotationState,
    Submission,
    SubmissionItem,
    User,
)
from app.modules import MODULE_CHORES
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    ScheduleMode,
    ScheduleUnit,
    SubmissionStatus,
    UserRole,
)
from app.schemas.workflow import (
    CreateSubmissionRequest,
    EligibleChoreResponse,
    SubmissionItemDecisionRequest,
    SubmissionItemResponse,
    SubmissionResponse,
    SubmissionReviewItemResponse,
    SubmissionReviewPageResponse,
    SubmissionReviewResponse,
)
from app.services.chores.eligibility import eligible_chores_for_child, resolve_active_child
from app.services.chores.rotation import advance_rotation_state_if_needed
from app.services.chores.submissions import (
    approval_occurrence_or_409,
    derive_submission_status,
    page_household_submissions,
    serialize_submission_review,
    serialize_submission_reviews,
    record_approved_occurrence,
)
from app.services.keyset_pagination import InvalidCursor
from app.services.notification_submissions import (
    notify_submission_approved,
    notify_submission_created,
)

router = APIRouter(tags=["workflow"])
_REQUIRE_CHORES_ACCESS = require_module_access(MODULE_CHORES, UserRole.PARENT, UserRole.PARENT_ADMIN, UserRole.CHILD)
_REQUIRE_CHORES_PARENT = require_module_access(MODULE_CHORES, UserRole.PARENT, UserRole.PARENT_ADMIN)


@router.get("/children/me/eligible-chores", response_model=list[EligibleChoreResponse])
def list_eligible_chores(
    target_date: date = Query(alias="date"),
    child_id: int | None = Query(default=None, gt=0),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_CHORES_ACCESS),
) -> list[EligibleChoreResponse]:
    child = resolve_active_child(session, user, child_id)
    return eligible_chores_for_child(session, child, target_date)


@router.post("/submissions", response_model=SubmissionResponse, status_code=status.HTTP_201_CREATED)
def create_submission(
    payload: CreateSubmissionRequest,
    child_id: int | None = Query(default=None, gt=0),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_CHORES_ACCESS),
) -> SubmissionResponse:
    child = resolve_active_child(session, user, child_id)
    eligible = eligible_chores_for_child(session, child, payload.for_date)
    eligible_chore_ids = {item.chore_id for item in eligible}

    invalid_chore_ids = [chore_id for chore_id in payload.chore_ids if chore_id not in eligible_chore_ids]
    if invalid_chore_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Chores are not eligible for submission: {invalid_chore_ids}",
        )

    submission = Submission(
        household_id=child.household_id,
        child_id=child.id,
        for_date=payload.for_date,
        status=SubmissionStatus.PENDING,
    )
    session.add(submission)
    session.flush()

    items: list[SubmissionItemResponse] = []
    for chore_id in payload.chore_ids:
        session.add(
            SubmissionItem(
                submission_id=submission.id,
                chore_id=chore_id,
                status=SubmissionStatus.PENDING,
            )
        )
        items.append(SubmissionItemResponse(chore_id=chore_id, status=SubmissionStatus.PENDING))

    session.flush()
    notify_submission_created(session, submission)
    session.commit()
    return SubmissionResponse(
        id=submission.id,
        child_id=submission.child_id,
        for_date=submission.for_date,
        status=submission.status,
        items=items,
    )


@router.get("/submissions", response_model=list[SubmissionReviewResponse])
def list_submissions(
    status_filter: SubmissionStatus | None = Query(default=None, alias="status"),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_CHORES_PARENT),
) -> list[SubmissionReviewResponse]:
    query: Select[tuple[Submission]] = (
        select(Submission)
        .where(Submission.household_id == user.household_id)
        .order_by(Submission.id.asc())
    )
    if status_filter is not None:
        query = query.where(Submission.status == status_filter)

    submissions = list(session.scalars(query).all())
    responses: list[SubmissionReviewResponse] = []
    for offset in range(0, len(submissions), 200):
        responses.extend(serialize_submission_reviews(session, submissions[offset : offset + 200]))
    return responses


@router.get("/submissions/page", response_model=SubmissionReviewPageResponse)
def list_submissions_page(
    status_filter: SubmissionStatus | None = Query(default=None, alias="status"),
    cursor: str | None = Query(default=None, min_length=1, max_length=2048),
    limit: int = Query(default=20, ge=1, le=50),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_CHORES_PARENT),
) -> SubmissionReviewPageResponse:
    try:
        page = page_household_submissions(
            session,
            user.household_id,
            status_filter=status_filter,
            cursor=cursor,
            limit=limit,
        )
    except InvalidCursor as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid cursor.",
        ) from exc
    return SubmissionReviewPageResponse(
        items=serialize_submission_reviews(session, page.rows),
        next_cursor=page.next_cursor,
    )


@router.post("/submissions/{submission_id}/approve-all", response_model=SubmissionReviewResponse)
def approve_submission(
    submission_id: int = Path(gt=0),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_CHORES_PARENT),
) -> SubmissionReviewResponse:
    submission = session.get(Submission, submission_id)
    if submission is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found.")
    if submission.household_id != user.household_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden.")
    if submission.status != SubmissionStatus.PENDING:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Submission was already processed.")

    items = list(session.scalars(select(SubmissionItem).where(SubmissionItem.submission_id == submission_id)).all())
    if not items:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Submission has no items.")

    chore_map = {
        row.id: row
        for row in session.scalars(select(Chore).where(Chore.id.in_([item.chore_id for item in items]))).all()
    }
    processed_rotation_chores: set[int] = set()

    for item in items:
        if item.status != SubmissionStatus.PENDING:
            continue

        chore = chore_map.get(item.chore_id)
        if chore is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chore not found for submission item.")
        occurrence_date = approval_occurrence_or_409(session, submission, chore)

        item.status = SubmissionStatus.APPROVED
        record_approved_occurrence(
            session,
            submission=submission,
            chore=chore,
            occurrence_date=occurrence_date,
        )

        if chore.id not in processed_rotation_chores:
            advance_rotation_state_if_needed(session, chore, occurrence_date)
            processed_rotation_chores.add(chore.id)

    submission.status = SubmissionStatus.APPROVED
    notify_submission_approved(session, submission)
    session.commit()
    session.refresh(submission)
    return serialize_submission_review(session, submission)


@router.post("/submissions/{submission_id}/items/{item_id}/decision", response_model=SubmissionReviewResponse)
def decide_submission_item(
    payload: SubmissionItemDecisionRequest,
    submission_id: int = Path(gt=0),
    item_id: int = Path(gt=0),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_CHORES_PARENT),
) -> SubmissionReviewResponse:
    submission = session.get(Submission, submission_id)
    if submission is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found.")
    if submission.household_id != user.household_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden.")
    if submission.status != SubmissionStatus.PENDING:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Submission was already processed.")

    item = session.scalar(
        select(SubmissionItem).where(
            SubmissionItem.id == item_id,
            SubmissionItem.submission_id == submission_id,
        )
    )
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission item not found.")
    if item.status != SubmissionStatus.PENDING:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Submission item was already processed.")

    item.status = payload.status
    if payload.status == SubmissionStatus.APPROVED:
        chore = session.get(Chore, item.chore_id)
        if chore is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chore not found for submission item.")
        occurrence_date = approval_occurrence_or_409(session, submission, chore)
        record_approved_occurrence(
            session,
            submission=submission,
            chore=chore,
            occurrence_date=occurrence_date,
        )
        advance_rotation_state_if_needed(session, chore, occurrence_date)

    submission_items = list(
        session.scalars(
            select(SubmissionItem).where(SubmissionItem.submission_id == submission_id).order_by(SubmissionItem.id.asc())
        ).all()
    )
    submission.status = derive_submission_status(submission_items)
    if payload.status == SubmissionStatus.APPROVED:
        notify_submission_approved(session, submission)
    session.commit()
    session.refresh(submission)
    return serialize_submission_review(session, submission)
