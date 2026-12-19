"""Authorization-aware packing of Calendar event source links."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
import json
from typing import Any
from urllib.parse import urlencode

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
    CalendarEventSourceLink,
    CalendarMember,
)
from app.models.chores import Chore, ChoreAllowedChild, ChoreRotationMember
from app.models.discovery import DiscoveryExplorationAccess, DiscoveryPackageGrant
from app.models.enums import UserRole
from app.models.family_tree import FamilyTreePartnerEpisode, FamilyTreePerson
from app.models.identity import Child
from app.models.recipes import Recipe
from app.schemas.calendar_layers import StoredSchoolLink
from app.services.calendar.layers_access import (
    PARENT_ROLES,
    current_actor,
    module_grants,
    require_module,
)
from app.services.calendar.layers_contracts import FAMILY_DATE_RE, MAX_PAGE
from app.services.calendar.membership_dates import load_household_membership_zone
from app.services.calendar.school_backrefs import build_school_link
from app.services.discovery import household_catalog


def pack_links(
    session: Session,
    *,
    household_id: int,
    identity: object,
    event_ids: Sequence[str],
) -> Mapping[str, dict[str, Any]]:
    """Batch-pack authorized school/source links from normalized core storage."""
    actor = current_actor(session, identity, household_id)
    grants = module_grants(
        session,
        actor,
        {"calendar", "homeschool", "chores", "discovery-lab", "recipes", "family-tree"},
    )
    require_module(grants, "calendar", manage=False)
    if len(event_ids) > MAX_PAGE or len(set(event_ids)) != len(event_ids):
        raise HTTPException(status_code=422, detail="Invalid Calendar event link batch.")
    if not event_ids:
        return {}
    events = {
        row.id: row
        for row in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == household_id,
                CalendarEvent.id.in_(event_ids),
            )
        )
    }
    if set(events) != set(event_ids):
        raise HTTPException(status_code=404, detail="Event not found.")
    actor_member = session.scalar(
        select(CalendarMember).where(
            CalendarMember.household_id == household_id,
            (
                (CalendarMember.child_id == actor.child_id)
                if actor.role == UserRole.CHILD
                else (CalendarMember.user_id == actor.id)
            ),
            CalendarMember.active_until.is_(None),
        )
    )
    if actor_member is None:
        raise HTTPException(status_code=404, detail="Calendar member not found.")
    participant_rows = list(
        session.execute(
            select(
                CalendarEventParticipant.event_id,
                CalendarEventParticipant.member_id,
            ).where(
                CalendarEventParticipant.household_id == household_id,
                CalendarEventParticipant.event_id.in_(event_ids),
            )
        )
    )
    grant_rows = list(
        session.execute(
            select(CalendarEventGrant.event_id, CalendarEventGrant.member_id).where(
                CalendarEventGrant.household_id == household_id,
                CalendarEventGrant.event_id.in_(event_ids),
            )
        )
    )
    participants: dict[str, set[str]] = {}
    viewers: dict[str, set[str]] = {}
    for event_id, member_id in participant_rows:
        participants.setdefault(event_id, set()).add(member_id)
    for event_id, member_id in grant_rows:
        viewers.setdefault(event_id, set()).add(member_id)
    involved_member_ids = {
        member_id
        for event_id in event_ids
        for member_id in (
            participants.get(event_id, set())
            | {events[event_id].created_by_member_id, events[event_id].organizer_member_id}
        )
    }
    member_kinds = {
        row.id: row.kind
        for row in session.scalars(
            select(CalendarMember).where(
                CalendarMember.household_id == household_id,
                CalendarMember.id.in_(involved_member_ids),
            )
        )
    }
    manageable: dict[str, bool] = {}
    for event_id, event in events.items():
        included = actor_member.id in participants.get(event_id, set()) | viewers.get(event_id, set())
        owner = actor_member.id in {event.created_by_member_id, event.organizer_member_id}
        child_participant = any(
            member_kinds.get(member_id) == "child"
            for member_id in participants.get(event_id, set())
        )
        creator_child = member_kinds.get(event.created_by_member_id) == "child"
        if event.scope == "family":
            can_view = True
        elif event.scope == "personal":
            can_view = owner or (actor.role != UserRole.CHILD and creator_child)
        else:
            can_view = included or owner or (actor.role != UserRole.CHILD and child_participant)
        if not can_view:
            raise HTTPException(status_code=404, detail="Event not found.")
        if actor.role == UserRole.CHILD:
            can_manage = event.scope == "personal" and owner
        elif event.scope == "personal":
            can_manage = owner or creator_child
        elif event.scope == "family":
            can_manage = True
        else:
            can_manage = owner or child_participant
        manageable[event_id] = can_manage

    source_rows = list(
        session.scalars(
            select(CalendarEventSourceLink)
            .where(
                CalendarEventSourceLink.household_id == household_id,
                CalendarEventSourceLink.event_id.in_(event_ids),
            )
            .order_by(
                CalendarEventSourceLink.event_id,
                CalendarEventSourceLink.kind,
                CalendarEventSourceLink.source_id,
            )
        )
    )
    recipe_ids = {
        int(row.source_id)
        for row in source_rows
        if row.kind == "recipe" and row.source_id.isdigit()
    }
    owned_recipes = set(
        session.scalars(
            select(Recipe.id).where(
                Recipe.household_id == household_id,
                Recipe.id.in_(recipe_ids or {-1}),
                Recipe.owner_user_id == actor.id,
                Recipe.archived_at.is_(None),
            )
        )
    )
    chore_ids = {
        int(row.source_id)
        for row in source_rows
        if row.kind == "chore_reservation" and row.source_id.isdigit()
    }
    chores = {
        row.id: row
        for row in session.scalars(
            select(Chore).where(
                Chore.household_id == household_id,
                Chore.id.in_(chore_ids or {-1}),
                Chore.archived_at.is_(None),
            )
        )
    }
    restricted = set(
        session.scalars(
            select(ChoreAllowedChild.chore_id)
            .where(ChoreAllowedChild.chore_id.in_(chore_ids or {-1}))
            .distinct()
        )
    )
    child_allowed = set()
    child_rotation = set()
    if actor.child_id is not None:
        child_allowed = set(
            session.scalars(
                select(ChoreAllowedChild.chore_id).where(
                    ChoreAllowedChild.chore_id.in_(chore_ids or {-1}),
                    ChoreAllowedChild.child_id == actor.child_id,
                )
            )
        )
        child_rotation = set(
            session.scalars(
                select(ChoreRotationMember.chore_id).where(
                    ChoreRotationMember.chore_id.in_(chore_ids or {-1}),
                    ChoreRotationMember.child_id == actor.child_id,
                )
            )
        )
    discovery_entries = {
        entry["id"]: entry for entry in household_catalog(session, household_id)
    } if any(row.kind == "discovery_activity" for row in source_rows) else {}
    discovery_overrides = {}
    discovery_packages = {}
    if actor.child_id is not None and discovery_entries:
        discovery_overrides = {
            row.exploration_id: row.enabled
            for row in session.scalars(
                select(DiscoveryExplorationAccess).where(
                    DiscoveryExplorationAccess.household_id == household_id,
                    DiscoveryExplorationAccess.child_id == actor.child_id,
                )
            )
        }
        discovery_packages = {
            row.package_id: row
            for row in session.scalars(
                select(DiscoveryPackageGrant).where(
                    DiscoveryPackageGrant.household_id == household_id,
                    DiscoveryPackageGrant.child_id == actor.child_id,
                )
            )
        }
    family_sources: set[str] = set()
    family_person_ids: set[int] = set()
    family_partner_ids: set[int] = set()
    for row in source_rows:
        if row.kind != "family_date":
            continue
        match = FAMILY_DATE_RE.fullmatch(row.source_id)
        if match is None:
            continue
        source_kind, raw_id, field = match.groups()
        if source_kind == "person" and field == "birth_date":
            family_person_ids.add(int(raw_id))
        elif source_kind == "partner" and field == "start_date":
            family_partner_ids.add(int(raw_id))
    for object_id, partial_date in session.execute(
        select(FamilyTreePerson.id, FamilyTreePerson.facts["birth_date"]).where(
            FamilyTreePerson.household_id == household_id,
            FamilyTreePerson.id.in_(family_person_ids or {-1}),
            FamilyTreePerson.archived_at.is_(None),
            FamilyTreePerson.merged_into_person_id.is_(None),
        )
    ):
        if _is_precise_partial_date(partial_date):
            family_sources.add(f"person:{object_id}:birth_date")
    for object_id, partial_date in session.execute(
        select(
            FamilyTreePartnerEpisode.id,
            FamilyTreePartnerEpisode.facts["start_date"],
        ).where(
            FamilyTreePartnerEpisode.household_id == household_id,
            FamilyTreePartnerEpisode.id.in_(family_partner_ids or {-1}),
        )
    ):
        if _is_precise_partial_date(partial_date):
            family_sources.add(f"partner:{object_id}:start_date")

    packed: dict[str, dict[str, Any]] = {
        event_id: {"source_links": []} for event_id in event_ids
    }
    for row in source_rows:
        permitted = False
        href: str | None = None
        if row.kind == "recipe" and grants.get("recipes", (False, False))[0]:
            permitted = row.source_id.isdigit() and int(row.source_id) in owned_recipes
            if permitted:
                href = "/recipes?" + urlencode({"recipe_id": row.source_id})
        elif row.kind == "chore_reservation" and grants.get("chores", (False, False))[0]:
            chore = chores.get(int(row.source_id)) if row.source_id.isdigit() else None
            if chore is not None:
                if actor.role == UserRole.CHILD:
                    permitted = chore.owner_user_id is None and (
                        (chore.assignment_mode.value != "ROTATING" or chore.id in child_rotation)
                        and (chore.id not in restricted or chore.id in child_allowed)
                    )
                    href = "/child/today" if permitted else None
                else:
                    permitted = chore.owner_user_id is None or chore.owner_user_id == actor.id
                    href = "/parent/chores" if permitted else None
                if href:
                    href += "?" + urlencode({"chore_id": row.source_id})
        elif row.kind == "discovery_activity" and grants.get("discovery-lab", (False, False))[0]:
            entry = discovery_entries.get(row.source_id)
            if entry is not None:
                if actor.role == UserRole.CHILD:
                    if entry.get("package"):
                        grant = discovery_packages.get(row.source_id)
                        permitted = bool(
                            grant
                            and grant.enabled
                            and grant.version == entry["package"]["version"]
                        )
                    else:
                        permitted = discovery_overrides.get(row.source_id, True)
                else:
                    permitted = True
                if permitted:
                    href = "/discovery-lab/" + row.source_id
        elif (
            row.kind == "family_date"
            and actor.role in PARENT_ROLES
            and grants.get("family-tree", (False, False))[0]
        ):
            permitted = row.source_id in family_sources
            if permitted:
                href = "/family-tree"
        if not permitted:
            continue
        item = {
            "kind": row.kind,
            "source_id": row.source_id,
            "label": _safe_link_label(row.safe_label),
        }
        if href is not None:
            item["href"] = href
        packed[row.event_id]["source_links"].append(item)

    calendar_view, calendar_manage = grants["calendar"]
    homeschool_view, homeschool_manage = grants.get("homeschool", (False, False))
    if calendar_view and homeschool_view and actor.role in PARENT_ROLES:
        school_links: dict[str, StoredSchoolLink] = {}
        for event_id, event in events.items():
            if event.school_link_json is None or event.status in {"cancelled", "deleted"}:
                continue
            try:
                document = json.loads(event.school_link_json)
                if isinstance(document, dict):
                    document = {
                        key: value
                        for key, value in document.items()
                        if key != "attendance_backrefs"
                    }
                school_links[event_id] = StoredSchoolLink.model_validate(document)
            except (TypeError, ValueError):
                raise HTTPException(
                    status_code=503,
                    detail="Stored Calendar school link is invalid.",
                ) from None
        if not school_links:
            return packed
        school_member_ids = {
            member_id
            for school in school_links.values()
            for member_id in school.student_member_ids
        }
        school_members = {
            member.id: member
            for member in session.scalars(
                select(CalendarMember).where(
                    CalendarMember.household_id == household_id,
                    CalendarMember.id.in_(school_member_ids or {""}),
                )
            )
        }
        school_child_ids = {
            member.child_id
            for member in school_members.values()
            if member.child_id is not None
        }
        active_student_ids = set(
            session.scalars(
                select(Child.id).where(
                    Child.household_id == household_id,
                    Child.id.in_(school_child_ids or {-1}),
                    Child.active.is_(True),
                )
            )
        )
        household_zone = load_household_membership_zone(
            session, household_id=household_id
        )
        for event_id, school in school_links.items():
            event = events[event_id]
            members = {
                member_id: school_members[member_id]
                for member_id in school.student_member_ids
                if member_id in school_members
            }
            if any(
                member.kind != "child"
                or member.active_until is not None
                or member.child_id not in active_student_ids
                for member in members.values()
            ) or set(members) != set(school.student_member_ids):
                continue
            if household_zone is None:
                continue
            packed[event_id]["school_link"] = build_school_link(
                student_member_ids=school.student_member_ids,
                subject_ids=school.subject_ids,
                students=[
                    {
                        "child_id": str(members[member_id].child_id),
                        "can_view": True,
                        "can_edit": bool(
                            calendar_manage
                            and homeschool_manage
                            and manageable[event_id]
                        ),
                    }
                    for member_id in school.student_member_ids
                ],
                start_utc=event.start_utc,
                end_utc=event.end_utc,
                household_zone=household_zone,
            )
    return packed


def _is_precise_partial_date(value: object) -> bool:
    if (
        not isinstance(value, dict)
        or value.get("precision") != "day"
        or not isinstance(value.get("value"), str)
    ):
        return False
    try:
        date.fromisoformat(value["value"])
    except ValueError:
        return False
    return True


def _safe_link_label(value: object) -> str:
    if isinstance(value, str):
        normalized = value.strip()
        if 1 <= len(normalized) <= 255:
            return normalized
    return "Linked item"


__all__ = ["pack_links"]
