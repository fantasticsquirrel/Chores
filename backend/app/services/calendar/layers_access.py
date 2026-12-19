"""Shared authorization and input helpers for Calendar layer services."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
import hashlib
import json
from typing import AbstractSet, Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMember
from app.models.chores import Chore
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.models.modules import HouseholdModuleAccess, Module, UserModuleAccess
from app.modules import DEFAULT_ROLE_MODULES


EXPLICIT_HOUSEHOLD_OPT_IN = {"calendar", "family-tree", "discovery-lab"}
PARENT_ROLES = {UserRole.PARENT, UserRole.PARENT_ADMIN}


def as_mapping(value: object) -> dict[str, Any]:
    if isinstance(value, Mapping):
        return dict(value)
    dump = getattr(value, "model_dump", None)
    if callable(dump):
        result = dump(mode="python", exclude_none=True)
        if isinstance(result, dict):
            return result
    raise HTTPException(status_code=422, detail="Invalid Calendar source link.")


def current_actor(session: Session, identity: object, household_id: int) -> User:
    candidate = getattr(identity, "user", identity)
    actor_id = getattr(candidate, "id", None) or getattr(identity, "user_id", None)
    if not isinstance(actor_id, int):
        raise HTTPException(status_code=401, detail="Not authenticated.")
    actor = session.scalar(
        select(User).where(
            User.id == actor_id,
            User.household_id == household_id,
            User.active.is_(True),
        ).execution_options(populate_existing=True)
    )
    if actor is None:
        raise HTTPException(status_code=401, detail="Not authenticated.")
    if actor.role == UserRole.CHILD:
        child = session.scalar(
            select(Child.id).where(
                Child.id == actor.child_id,
                Child.household_id == household_id,
                Child.active.is_(True),
            )
        )
        if child is None:
            raise HTTPException(status_code=401, detail="Not authenticated.")
    return actor


def module_grants(
    session: Session, actor: User, module_keys: AbstractSet[str]
) -> dict[str, tuple[bool, bool]]:
    """Resolve effective grants without ModuleService.ensure_catalog writes."""

    keys = sorted(module_keys)
    catalog = {
        key: enabled
        for key, enabled in session.execute(
            select(Module.key, Module.enabled).where(Module.key.in_(keys))
        )
    }
    household = {
        key: enabled
        for key, enabled in session.execute(
            select(HouseholdModuleAccess.module_key, HouseholdModuleAccess.enabled).where(
                HouseholdModuleAccess.household_id == actor.household_id,
                HouseholdModuleAccess.module_key.in_(keys),
            )
        )
    }
    user_rows = {
        key: (can_view, can_manage)
        for key, can_view, can_manage in session.execute(
            select(
                UserModuleAccess.module_key,
                UserModuleAccess.can_view,
                UserModuleAccess.can_manage,
            ).where(
                UserModuleAccess.user_id == actor.id,
                UserModuleAccess.module_key.in_(keys),
            )
        )
    }
    defaults = set(DEFAULT_ROLE_MODULES.get(actor.role, ()))
    result: dict[str, tuple[bool, bool]] = {}
    for key in keys:
        household_enabled = household.get(key, key not in EXPLICIT_HOUSEHOLD_OPT_IN)
        view = bool(catalog.get(key, False) and household_enabled and key in defaults)
        if household.get(key) is True and catalog.get(key, False):
            view = True
        override = user_rows.get(key)
        if override is not None:
            view = bool(catalog.get(key, False) and household_enabled and override[0])
        if key in {"family-tree", "homeschool"} and actor.role == UserRole.CHILD:
            view = False
        manage = bool(view and (override[1] if override is not None else True))
        result[key] = view, manage
    return result


def require_module(grants: Mapping[str, tuple[bool, bool]], key: str, *, manage: bool) -> None:
    view, can_manage = grants.get(key, (False, False))
    if not view or (manage and not can_manage):
        raise HTTPException(status_code=403, detail="Forbidden.")


def calendar_members(
    session: Session, *, household_id: int, member_ids: set[str]
) -> dict[str, CalendarMember]:
    if not member_ids:
        return {}
    rows = list(
        session.scalars(
            select(CalendarMember).where(
                CalendarMember.household_id == household_id,
                CalendarMember.id.in_(member_ids),
            )
        )
    )
    result = {row.id: row for row in rows}
    if set(result) != member_ids:
        raise HTTPException(status_code=404, detail="Calendar member not found.")
    return result


def extract_attendees(
    links: Sequence[Mapping[str, Any]],
    event: object | None,
    explicit: AbstractSet[str] | None,
) -> set[str] | None:
    if explicit is not None:
        return set(explicit)
    for link in links:
        values = link.get("attendee_member_ids")
        if isinstance(values, list) and all(isinstance(item, str) for item in values):
            return set(values)
    if event is None:
        return None
    participants = getattr(event, "participants", None)
    if participants is None:
        return None
    result: set[str] = set()
    for participant in participants:
        member_id = getattr(participant, "member_id", None)
        if isinstance(member_id, str):
            result.add(member_id)
            continue
    return result


def normalize_link_inputs(links: object) -> list[dict[str, Any]]:
    if isinstance(links, Mapping) or callable(getattr(links, "model_dump", None)):
        bundle = as_mapping(links)
        normalized: list[dict[str, Any]] = []
        school = bundle.get("school_link")
        if school is not None:
            normalized.append({"kind": "school", **as_mapping(school)})
        for value in bundle.get("source_links", []):
            normalized.append(as_mapping(value))
        return normalized
    if not isinstance(links, Sequence) or isinstance(links, (str, bytes)):
        raise HTTPException(status_code=422, detail="Invalid Calendar source links.")
    return [as_mapping(value) for value in links]


def positive_source_ids(links: Sequence[Mapping[str, Any]], label: str) -> list[int]:
    try:
        values = [int(link.get("source_id")) for link in links]
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail=f"Invalid {label} link.") from None
    if any(value <= 0 for value in values):
        raise HTTPException(status_code=422, detail=f"Invalid {label} link.")
    return values


def chore_revision(chore: Chore) -> str:
    raw = json.dumps(
        [
            chore.name,
            chore.start_date.isoformat(),
            chore.expires_at.isoformat() if chore.expires_at else None,
            chore.timeout_days,
            chore.schedule_mode.value,
            chore.schedule_interval,
            chore.schedule_unit.value if chore.schedule_unit else None,
            chore.completion_mode.value,
            chore.assignment_mode.value,
            chore.owner_user_id,
        ],
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(raw).hexdigest()


__all__ = [
    "PARENT_ROLES",
    "as_mapping",
    "calendar_members",
    "chore_revision",
    "current_actor",
    "extract_attendees",
    "module_grants",
    "normalize_link_inputs",
    "positive_source_ids",
    "require_module",
]
