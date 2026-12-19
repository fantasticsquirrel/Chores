from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarResource,
)
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.calendar import CreateResourceRequest, UpdateResourceRequest
from app.services.calendar.access import fail
from app.services.calendar.resource_usage import require_resource_not_in_use


def pack_resource(row: CalendarResource, *, can_manage: bool) -> dict:
    return {
        "id": row.id,
        "version": row.version,
        "name": row.name,
        "kind": row.kind,
        **({"color": row.color} if row.color else {}),
        "active": row.active,
        "allowed_actions": ["view", *(["manage"] if can_manage else [])],
    }


def list_resources(session: Session, *, identity: User) -> list[CalendarResource]:
    _require_parent(identity)
    return list(
        session.scalars(
            select(CalendarResource)
            .where(
                CalendarResource.household_id == identity.household_id,
                CalendarResource.active.is_(True),
            )
            .order_by(CalendarResource.name, CalendarResource.id)
        )
    )


def _require_parent(identity: User) -> None:
    if identity.role not in {UserRole.PARENT, UserRole.PARENT_ADMIN}:
        fail("forbidden", "Only a parent may manage Calendar resources.", 403)


def _serialize_resource_mutation(session: Session) -> None:
    connection = session.connection()
    if connection.dialect.name != "sqlite":
        return
    raw_connection = connection.connection.driver_connection
    if not raw_connection.in_transaction:
        connection.exec_driver_sql("BEGIN IMMEDIATE")


def get_resource(
    session: Session, *, identity: User, resource_id: str
) -> CalendarResource:
    row = session.scalar(
        select(CalendarResource).where(
            CalendarResource.id == resource_id,
            CalendarResource.household_id == identity.household_id,
        )
    )
    if row is None:
        fail("not_found", "Calendar resource not found.", 404)
    return row


def create_resource_no_commit(
    session: Session, *, identity: User, payload: CreateResourceRequest
) -> CalendarResource:
    _require_parent(identity)
    duplicate = session.scalar(
        select(CalendarResource.id).where(
            CalendarResource.household_id == identity.household_id,
            CalendarResource.name == payload.name,
        )
    )
    if duplicate is not None:
        fail("validation_error", "A Calendar resource with this name already exists.", 422)
    row = CalendarResource(
        household_id=identity.household_id,
        name=payload.name,
        kind=payload.kind,
        color=payload.color,
        active=True,
    )
    session.add(row)
    session.flush()
    return row


def update_resource_no_commit(
    session: Session,
    *,
    identity: User,
    resource_id: str,
    payload: UpdateResourceRequest,
) -> CalendarResource:
    _require_parent(identity)
    _serialize_resource_mutation(session)
    row = get_resource(session, identity=identity, resource_id=resource_id)
    if row.version != payload.expected_version:
        fail("stale_version", "Calendar resource changed; reload before saving.", 409, current_version=row.version)
    if not row.active:
        fail("resource_retired", "Retired Calendar resources cannot be changed.", 409)
    if "active" in payload.model_fields_set and payload.active is False:
        require_resource_not_in_use(session, row=row)
    if "name" in payload.model_fields_set:
        duplicate = session.scalar(
            select(CalendarResource.id).where(
                CalendarResource.household_id == identity.household_id,
                CalendarResource.name == payload.name,
                CalendarResource.id != row.id,
            )
        )
        if duplicate is not None:
            fail("validation_error", "A Calendar resource with this name already exists.", 422)
    for field in ("name", "kind", "color", "active"):
        if field in payload.model_fields_set:
            setattr(row, field, getattr(payload, field))
    row.version += 1
    row.updated_at = datetime.now(UTC)
    session.flush()
    return row


def delete_resource_no_commit(
    session: Session,
    *,
    identity: User,
    resource_id: str,
    expected_version: int,
) -> CalendarResource:
    _require_parent(identity)
    _serialize_resource_mutation(session)
    row = get_resource(session, identity=identity, resource_id=resource_id)
    if row.version != expected_version:
        fail("stale_version", "Calendar resource changed; reload before deleting.", 409, current_version=row.version)
    if not row.active:
        fail("resource_retired", "Calendar resource is already retired.", 409)
    require_resource_not_in_use(session, row=row)
    row.active = False
    row.version += 1
    row.updated_at = datetime.now(UTC)
    session.flush()
    return row


__all__ = [
    "create_resource_no_commit",
    "delete_resource_no_commit",
    "list_resources",
    "pack_resource",
    "update_resource_no_commit",
]
