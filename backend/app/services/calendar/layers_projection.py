"""Read-only Calendar projections for attendance, chores, and family dates."""

from __future__ import annotations

import base64
from collections.abc import Sequence
from datetime import date
import hashlib
import json
from typing import AbstractSet
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMember
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.schemas.calendar_layers import (
    CalendarLayerItem,
    CalendarLayersResponse,
    CalendarSourceSummary,
)
from app.services.calendar.layers_access import (
    PARENT_ROLES,
    current_actor,
    module_grants,
    require_module,
)
from app.services.calendar.layers_attendance import project_attendance
from app.services.calendar.layers_chores import project_chores
from app.services.calendar.layers_contracts import MAX_PAGE, MAX_RANGE_DAYS, SOURCE_MODULES
from app.services.calendar.layers_family_dates import project_family_dates


def _resolve_member_scope(
    session: Session, actor: User, member_ids: Sequence[str], start: date, end: date
) -> tuple[set[int], dict[int, str], str | None, bool]:
    roster = list(
        session.scalars(
            select(CalendarMember).where(
                CalendarMember.household_id == actor.household_id,
                (CalendarMember.active_from.is_(None) | (CalendarMember.active_from < end)),
                (CalendarMember.active_until.is_(None) | (CalendarMember.active_until >= start)),
            )
        )
    )
    active_child_ids = set(
        session.scalars(
            select(Child.id).where(
                Child.household_id == actor.household_id,
                Child.active.is_(True),
            )
        )
    )
    active_parent_ids = set(
        session.scalars(
            select(User.id).where(
                User.household_id == actor.household_id,
                User.active.is_(True),
                User.role.in_((UserRole.PARENT_ADMIN, UserRole.PARENT)),
            )
        )
    )
    roster = [
        member
        for member in roster
        if (member.kind == "child" and member.child_id in active_child_ids)
        or (member.kind == "parent" and member.user_id in active_parent_ids)
    ]
    by_id = {member.id: member for member in roster}
    self_member = next(
        (
            member
            for member in roster
            if (actor.role == UserRole.CHILD and member.child_id == actor.child_id)
            or (actor.role != UserRole.CHILD and member.user_id == actor.id)
        ),
        None,
    )
    if self_member is None:
        raise HTTPException(
            status_code=503,
            detail="Calendar roster is not initialized. Reload Calendar members.",
        )
    if not member_ids:
        if actor.role == UserRole.CHILD:
            child_ids = {actor.child_id} if actor.child_id is not None else set()
            child_map = {
                member.child_id: member.id
                for member in roster
                if member.child_id in child_ids
            }
            return child_ids, child_map, self_member.id if self_member else None, True
        child_map = {
            member.child_id: member.id
            for member in roster
            if member.kind == "child" and member.child_id is not None
        }
        return set(child_map), child_map, self_member.id if self_member else None, True
    if len(member_ids) > 24 or len(set(member_ids)) != len(member_ids):
        raise HTTPException(status_code=422, detail="Invalid Calendar member filter.")
    if any(member_id not in by_id for member_id in member_ids):
        raise HTTPException(status_code=404, detail="Calendar member not found.")
    selected = [by_id[member_id] for member_id in member_ids]
    if actor.role == UserRole.CHILD and (
        self_member is None
        or len(selected) != 1
        or selected[0].id != self_member.id
    ):
        raise HTTPException(status_code=404, detail="Calendar member not found.")
    child_map = {
        member.child_id: member.id
        for member in selected
        if member.kind == "child" and member.child_id is not None
    }
    return (
        set(child_map),
        child_map,
        self_member.id if self_member else None,
        bool(self_member and self_member.id in member_ids),
    )


def _cursor_fingerprint(
    actor: User,
    start: date,
    end: date,
    timezone: str,
    member_ids: Sequence[str],
    layers: AbstractSet[str],
    include_completed: bool,
    member_match: str,
) -> str:
    raw = json.dumps(
        [
            actor.id,
            actor.household_id,
            start.isoformat(),
            end.isoformat(),
            timezone,
            sorted(member_ids),
            sorted(layers),
            include_completed,
            member_match,
        ],
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(raw).hexdigest()[:20]


def _decode_cursor(cursor: str | None, fingerprint: str) -> int:
    if cursor is None:
        return 0
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        payload = json.loads(raw)
        if (
            not isinstance(payload, dict)
            or payload.get("f") != fingerprint
            or not isinstance(payload.get("o"), int)
            or not 0 <= payload["o"] <= 100_000
        ):
            raise ValueError
        return payload["o"]
    except (ValueError, TypeError, json.JSONDecodeError):
        raise HTTPException(status_code=422, detail="Invalid Calendar layer cursor.") from None


def _encode_cursor(offset: int, fingerprint: str) -> str:
    raw = json.dumps({"f": fingerprint, "o": offset}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _matches_members(
    item: CalendarLayerItem, selected: set[str], member_match: str
) -> bool:
    if not selected:
        return True
    actual = set(item.member_ids)
    if member_match == "together":
        return selected.issubset(actual)
    if member_match == "only":
        return actual == selected
    return bool(actual & selected)


def project_layers(
    session: Session,
    *,
    actor: object,
    start: date,
    end: date,
    timezone: str,
    member_ids: Sequence[str],
    requested_layers: AbstractSet[str],
    include_completed_chores: bool = False,
    member_match: str = "any",
    cursor: str | None = None,
    limit: int = MAX_PAGE,
) -> CalendarLayersResponse:
    household_id = getattr(getattr(actor, "user", actor), "household_id", None)
    if not isinstance(household_id, int):
        raise HTTPException(status_code=401, detail="Not authenticated.")
    actor_row = current_actor(session, actor, household_id)
    if end <= start or (end - start).days > MAX_RANGE_DAYS:
        raise HTTPException(status_code=422, detail="Calendar range must be 1 to 62 days.")
    if not 1 <= limit <= MAX_PAGE:
        raise HTTPException(status_code=422, detail="Calendar page limit is invalid.")
    try:
        ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(status_code=422, detail="Unknown time zone.") from None
    if not requested_layers or not requested_layers.issubset(SOURCE_MODULES):
        raise HTTPException(status_code=422, detail="Invalid Calendar layer selection.")
    if member_match not in {"any", "together", "only"}:
        raise HTTPException(status_code=422, detail="Invalid member match mode.")

    grants = module_grants(
        session,
        actor_row,
        {"calendar", *(SOURCE_MODULES[layer] for layer in requested_layers)},
    )
    require_module(grants, "calendar", manage=False)
    child_ids, child_member_ids, self_member_id, includes_self = _resolve_member_scope(
        session, actor_row, member_ids, start, end
    )
    all_items: list[CalendarLayerItem] = []
    summaries: list[CalendarSourceSummary] = []

    for layer in sorted(requested_layers):
        module_key = SOURCE_MODULES[layer]
        enabled = grants.get(module_key, (False, False))[0]
        if layer == "birthdays" and actor_row.role not in PARENT_ROLES:
            enabled = False
        if not enabled:
            summaries.append(
                CalendarSourceSummary(layer=layer, status="disabled", count=0)
            )
            continue
        if layer == "attendance":
            items, complete = project_attendance(
                session,
                household_id=actor_row.household_id,
                start=start,
                end=end,
                child_ids=child_ids,
                format_child_member_id=lambda value: child_member_ids[value],
            )
        elif layer == "chores":
            items, complete = project_chores(
                session,
                household_id=actor_row.household_id,
                start=start,
                end=end,
                child_ids=child_ids,
                format_child_member_id=lambda value: child_member_ids[value],
                format_user_member_id=lambda _value: self_member_id or "",
                viewer_user_id=actor_row.id,
                viewer_child_id=(actor_row.child_id if actor_row.role == UserRole.CHILD else None),
                include_parent_tasks=(actor_row.role in PARENT_ROLES and includes_self),
                include_completed=include_completed_chores,
                limit=MAX_PAGE,
            )
        else:
            items, complete = project_family_dates(
                session,
                household_id=actor_row.household_id,
                start=start,
                end=end,
                limit=MAX_PAGE,
            )
        selected = set(member_ids)
        items = [item for item in items if _matches_members(item, selected, member_match)]
        all_items.extend(items)
        summaries.append(
            CalendarSourceSummary(
                layer=layer,
                status="complete" if complete else "partial",
                count=len(items),
            )
        )

    all_items.sort(key=lambda item: (item.date, item.layer, item.title.casefold(), item.id))
    fingerprint = _cursor_fingerprint(
        actor_row,
        start,
        end,
        timezone,
        member_ids,
        requested_layers,
        include_completed_chores,
        member_match,
    )
    offset = _decode_cursor(cursor, fingerprint)
    page = all_items[offset : offset + limit]
    next_offset = offset + len(page)
    next_cursor = (
        _encode_cursor(next_offset, fingerprint) if next_offset < len(all_items) else None
    )
    return CalendarLayersResponse(
        items=page,
        source_summaries=summaries,
        next_cursor=next_cursor,
    )


__all__ = ["MAX_PAGE", "MAX_RANGE_DAYS", "SOURCE_MODULES", "project_layers"]
