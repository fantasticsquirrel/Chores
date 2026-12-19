"""Read-only Calendar source catalogs resolved from opaque member identities."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMember
from app.models.chores import Chore, ChoreAllowedChild, ChoreRotationMember
from app.models.discovery import DiscoveryExplorationAccess, DiscoveryPackageGrant
from app.models.enums import AssignmentMode, UserRole
from app.models.identity import Child, User
from app.services.calendar.layers_access import (
    current_actor,
    module_grants,
    require_module,
)
from app.services.calendar.membership_dates import (
    load_household_membership_zone,
    membership_day,
)
from app.services.discovery import household_catalog


SourceOptionKind = Literal["discovery_activity", "chore_reservation"]
MAX_SELECTED_CHILDREN = 24
MAX_SOURCE_CANDIDATES = 2_000
MAX_SOURCE_OPTIONS = 500
PARENT_ROLES = {UserRole.PARENT_ADMIN, UserRole.PARENT}


def _fail_not_found() -> None:
    raise HTTPException(status_code=404, detail="Calendar member not found.")


def _selected_children(
    session: Session,
    *,
    household_id: int,
    member_ids: list[str],
    now: datetime | None = None,
) -> list[int]:
    if (
        not member_ids
        or len(member_ids) > MAX_SELECTED_CHILDREN
        or len(set(member_ids)) != len(member_ids)
    ):
        raise HTTPException(
            status_code=422,
            detail="Selected child member IDs must be unique and bounded.",
        )
    zone = load_household_membership_zone(session, household_id=household_id)
    if zone is None:
        _fail_not_found()
    today = membership_day(now or datetime.now(UTC), zone)
    rows = list(
        session.execute(
            select(CalendarMember.id, CalendarMember.child_id)
            .join(
                Child,
                (Child.id == CalendarMember.child_id)
                & (Child.household_id == CalendarMember.household_id),
            )
            .where(
                CalendarMember.household_id == household_id,
                CalendarMember.id.in_(member_ids),
                CalendarMember.kind == "child",
                CalendarMember.active_until.is_(None),
                or_(
                    CalendarMember.active_from.is_(None),
                    CalendarMember.active_from <= today,
                ),
                Child.active.is_(True),
            )
        )
    )
    child_by_member = {
        member_id: child_id
        for member_id, child_id in rows
        if child_id is not None
    }
    if set(child_by_member) != set(member_ids):
        _fail_not_found()
    return [child_by_member[member_id] for member_id in member_ids]


def _discovery_options(
    session: Session, *, household_id: int, child_ids: list[int]
) -> list[dict[str, str]]:
    entries = household_catalog(session, household_id)
    if len(entries) > MAX_SOURCE_CANDIDATES:
        raise HTTPException(status_code=409, detail="Calendar source catalog is too large.")
    entry_ids = [entry["id"] for entry in entries]
    overrides = {
        (row.child_id, row.exploration_id): row.enabled
        for row in session.scalars(
            select(DiscoveryExplorationAccess).where(
                DiscoveryExplorationAccess.household_id == household_id,
                DiscoveryExplorationAccess.child_id.in_(child_ids),
                DiscoveryExplorationAccess.exploration_id.in_(entry_ids or [""]),
            )
        )
    }
    package_grants = {
        (row.child_id, row.package_id): row
        for row in session.scalars(
            select(DiscoveryPackageGrant).where(
                DiscoveryPackageGrant.household_id == household_id,
                DiscoveryPackageGrant.child_id.in_(child_ids),
                DiscoveryPackageGrant.package_id.in_(entry_ids or [""]),
            )
        )
    }
    result: list[dict[str, str]] = []
    for entry in entries:
        source_id = entry["id"]
        package = entry.get("package")
        permitted = True
        for child_id in child_ids:
            if package:
                grant = package_grants.get((child_id, source_id))
                permitted = bool(
                    grant
                    and grant.enabled
                    and grant.version == package.get("version")
                )
            else:
                permitted = overrides.get((child_id, source_id), True)
            if not permitted:
                break
        if permitted:
            result.append(
                {
                    "kind": "discovery_activity",
                    "source_id": source_id,
                    "title": entry["title"][:255],
                }
            )
    return _bounded_options(result)


def _chore_options(
    session: Session, *, actor: User, child_ids: list[int]
) -> list[dict[str, str]]:
    rows = list(
        session.scalars(
            select(Chore)
            .where(
                Chore.household_id == actor.household_id,
                Chore.archived_at.is_(None),
                or_(Chore.owner_user_id.is_(None), Chore.owner_user_id == actor.id),
            )
            .order_by(Chore.id)
            .limit(MAX_SOURCE_CANDIDATES + 1)
        )
    )
    if len(rows) > MAX_SOURCE_CANDIDATES:
        raise HTTPException(status_code=409, detail="Calendar source catalog is too large.")
    chore_ids = [row.id for row in rows]
    allowed: dict[int, set[int]] = {}
    for chore_id, child_id in session.execute(
        select(ChoreAllowedChild.chore_id, ChoreAllowedChild.child_id).where(
            ChoreAllowedChild.chore_id.in_(chore_ids or [-1])
        )
    ):
        allowed.setdefault(chore_id, set()).add(child_id)
    rotations: dict[int, set[int]] = {}
    for chore_id, child_id in session.execute(
        select(ChoreRotationMember.chore_id, ChoreRotationMember.child_id).where(
            ChoreRotationMember.chore_id.in_(chore_ids or [-1])
        )
    ):
        rotations.setdefault(chore_id, set()).add(child_id)

    selected = set(child_ids)
    result = []
    for row in rows:
        permitted_children = allowed.get(row.id)
        if permitted_children and not selected.issubset(permitted_children):
            continue
        if (
            row.assignment_mode == AssignmentMode.ROTATING
            and not selected.issubset(rotations.get(row.id, set()))
        ):
            continue
        result.append(
            {
                "kind": "chore_reservation",
                "source_id": str(row.id),
                "title": row.name,
            }
        )
    return _bounded_options(result)


def _bounded_options(options: list[dict[str, str]]) -> list[dict[str, str]]:
    if len(options) > MAX_SOURCE_OPTIONS:
        raise HTTPException(status_code=409, detail="Calendar source catalog is too large.")
    return options


def source_options(
    session: Session,
    *,
    actor: User,
    kind: SourceOptionKind,
    selected_child_member_ids: list[str],
    now: datetime | None = None,
) -> list[dict[str, str]]:
    """Return the intersection authorized for every selected active child."""

    current = current_actor(session, actor, actor.household_id)
    if current.role not in PARENT_ROLES:
        raise HTTPException(status_code=403, detail="Forbidden.")
    source_module = {
        "discovery_activity": "discovery-lab",
        "chore_reservation": "chores",
    }.get(kind)
    if source_module is None:
        raise HTTPException(status_code=422, detail="Unsupported Calendar source kind.")
    grants = module_grants(session, current, {"calendar", source_module})
    require_module(grants, "calendar", manage=True)
    require_module(grants, source_module, manage=False)
    child_ids = _selected_children(
        session,
        household_id=current.household_id,
        member_ids=selected_child_member_ids,
        now=now,
    )
    if kind == "discovery_activity":
        return _discovery_options(
            session, household_id=current.household_id, child_ids=child_ids
        )
    return _chore_options(session, actor=current, child_ids=child_ids)


__all__ = ["SourceOptionKind", "source_options"]
