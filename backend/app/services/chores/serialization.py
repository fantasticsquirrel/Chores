"""Response serialization for managed chores."""

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.chores import Chore, ChoreAllowedChild, ChoreRotationMember
from app.schemas.chores import ChoreResponse


def serialize_chore(session: Session, chore: Chore) -> ChoreResponse:
    return serialize_chores(session, [chore])[0]


def serialize_chores(session: Session, chores: Sequence[Chore]) -> list[ChoreResponse]:
    if not chores:
        return []
    chore_ids = [chore.id for chore in chores]
    allowed_by_chore: dict[int, list[int]] = {chore_id: [] for chore_id in chore_ids}
    for chore_id, child_id in session.execute(
        select(ChoreAllowedChild.chore_id, ChoreAllowedChild.child_id)
        .where(ChoreAllowedChild.chore_id.in_(chore_ids))
        .order_by(ChoreAllowedChild.chore_id, ChoreAllowedChild.child_id)
    ):
        allowed_by_chore[chore_id].append(child_id)

    rotation_by_chore: dict[int, list[int]] = {chore_id: [] for chore_id in chore_ids}
    for chore_id, child_id in session.execute(
        select(ChoreRotationMember.chore_id, ChoreRotationMember.child_id)
        .where(ChoreRotationMember.chore_id.in_(chore_ids))
        .order_by(ChoreRotationMember.chore_id, ChoreRotationMember.position)
    ):
        rotation_by_chore[chore_id].append(child_id)

    responses: list[ChoreResponse] = []
    for chore in chores:
        response = ChoreResponse.model_validate(chore)
        response.allowed_child_ids = allowed_by_chore[chore.id]
        response.rotation_order = rotation_by_chore[chore.id]
        responses.append(response)
    return responses


__all__ = ["serialize_chore", "serialize_chores"]
