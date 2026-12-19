from __future__ import annotations

from datetime import UTC, datetime
import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarSavedView
from app.models.identity import User
from app.schemas.calendar import CreateViewRequest, UpdateViewRequest
from app.services.calendar.access import fail


def pack_view(row: CalendarSavedView) -> dict[str, Any]:
    return {
        "id": row.id,
        "version": row.version,
        "name": row.name,
        "mode": row.mode,
        "timezone": row.timezone,
        "week_start": row.week_start,
        "time_format": row.time_format,
        "filter": json.loads(row.filter_json),
    }


def list_views(session: Session, *, identity: User) -> list[CalendarSavedView]:
    return list(
        session.scalars(
            select(CalendarSavedView)
            .where(
                CalendarSavedView.household_id == identity.household_id,
                CalendarSavedView.user_id == identity.id,
            )
            .order_by(CalendarSavedView.name, CalendarSavedView.id)
        )
    )


def create_view_no_commit(
    session: Session, *, identity: User, payload: CreateViewRequest
) -> CalendarSavedView:
    duplicate = session.scalar(
        select(CalendarSavedView.id).where(
            CalendarSavedView.user_id == identity.id,
            CalendarSavedView.name == payload.name,
        )
    )
    if duplicate is not None:
        fail("validation_error", "A saved view with this name already exists.", 422)
    row = CalendarSavedView(
        household_id=identity.household_id,
        user_id=identity.id,
        name=payload.name,
        mode=payload.mode,
        timezone=payload.timezone,
        week_start=payload.week_start,
        time_format=payload.time_format,
        filter_json=json.dumps(payload.filter.model_dump(mode="json"), separators=(",", ":")),
    )
    session.add(row)
    session.flush()
    return row


def get_view(session: Session, *, identity: User, view_id: str) -> CalendarSavedView:
    row = session.scalar(
        select(CalendarSavedView).where(
            CalendarSavedView.id == view_id,
            CalendarSavedView.household_id == identity.household_id,
            CalendarSavedView.user_id == identity.id,
        )
    )
    if row is None:
        fail("not_found", "Saved view not found.", 404)
    return row


def update_view_no_commit(
    session: Session,
    *,
    identity: User,
    view_id: str,
    payload: UpdateViewRequest,
) -> CalendarSavedView:
    row = get_view(session, identity=identity, view_id=view_id)
    if row.version != payload.expected_version:
        fail("stale_version", "Saved view changed; reload before saving.", 409, current_version=row.version)
    if "name" in payload.model_fields_set:
        duplicate = session.scalar(
            select(CalendarSavedView.id).where(
                CalendarSavedView.user_id == identity.id,
                CalendarSavedView.name == payload.name,
                CalendarSavedView.id != row.id,
            )
        )
        if duplicate is not None:
            fail("validation_error", "A saved view with this name already exists.", 422)
    for name in ("name", "mode", "timezone", "week_start", "time_format"):
        if name in payload.model_fields_set:
            setattr(row, name, getattr(payload, name))
    if "filter" in payload.model_fields_set and payload.filter is not None:
        row.filter_json = json.dumps(payload.filter.model_dump(mode="json"), separators=(",", ":"))
    row.version += 1
    row.updated_at = datetime.now(UTC)
    session.flush()
    return row


def delete_view_no_commit(
    session: Session, *, identity: User, view_id: str, expected_version: int
) -> str:
    row = get_view(session, identity=identity, view_id=view_id)
    if row.version != expected_version:
        fail("stale_version", "Saved view changed; reload before deleting.", 409, current_version=row.version)
    session.delete(row)
    session.flush()
    return view_id


__all__ = [
    "create_view_no_commit",
    "delete_view_no_commit",
    "list_views",
    "pack_view",
    "update_view_no_commit",
]
