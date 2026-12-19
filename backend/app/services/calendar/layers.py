"""Stable validation and public entry points for Calendar layer services."""

from __future__ import annotations

from datetime import date
from typing import AbstractSet

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.chores import Chore, ChoreAllowedChild, ChoreRotationMember
from app.models.discovery import DiscoveryExplorationAccess, DiscoveryPackageGrant
from app.models.enums import UserRole
from app.models.family_tree import FamilyTreePartnerEpisode, FamilyTreePerson
from app.models.homeschool import HomeschoolSubject
from app.models.identity import Child
from app.models.recipes import Recipe
from app.schemas.calendar_layers import ValidatedLayerLink
from app.services.calendar.layers_access import (
    EXPLICIT_HOUSEHOLD_OPT_IN,
    PARENT_ROLES,
    calendar_members as _calendar_members,
    chore_revision as _chore_revision,
    current_actor as _current_actor,
    extract_attendees as _extract_attendees,
    module_grants as _module_grants,
    normalize_link_inputs as _normalize_link_inputs,
    positive_source_ids as _positive_source_ids,
    require_module as _require_module,
)
from app.services.calendar.layers_chores import chore_counts_for_display
from app.services.calendar.layers_contracts import (
    FAMILY_DATE_RE,
    MAX_PAGE,
    MAX_RANGE_DAYS,
    SOURCE_MODULES,
)
from app.services.calendar.layers_packing import pack_links
from app.services.calendar.layers_projection import project_layers
from app.services.discovery import household_catalog


def validate_links(
    session: Session,
    *,
    household_id: int,
    identity: object | None = None,
    links: object = (),
    event: object | None = None,
    actor: object | None = None,
    source_links: object | None = None,
    attendee_member_ids: AbstractSet[str] | None = None,
    existing_source_links: object = (),
) -> list[ValidatedLayerLink]:
    """Normalize and authorize event links without staging any database change.

    The aliases keep the published early layers contract compatible while core
    uses the exact `household_id/identity/links/event` call shape.
    """

    del existing_source_links
    identity = identity if identity is not None else actor
    if identity is None:
        raise HTTPException(status_code=401, detail="Not authenticated.")
    if source_links is not None:
        links = source_links
    actor_row = _current_actor(session, identity, household_id)
    raw_links = _normalize_link_inputs(links)
    if len(raw_links) > 20:
        raise HTTPException(status_code=422, detail="Too many Calendar source links.")
    kinds = [link.get("kind") for link in raw_links]
    allowed_kinds = {
        "school",
        "discovery_activity",
        "recipe",
        "chore_reservation",
        "family_date",
    }
    if any(kind not in allowed_kinds for kind in kinds):
        raise HTTPException(status_code=422, detail="Unsupported Calendar source link.")
    dedupe_keys: list[tuple[object, object]] = []
    for link in raw_links:
        key = (link.get("kind"), link.get("source_id"))
        if link.get("kind") == "school":
            key = ("school", None)
        dedupe_keys.append(key)
    if len(set(dedupe_keys)) != len(dedupe_keys):
        raise HTTPException(status_code=422, detail="Calendar source links must be unique.")

    needed_modules = {"calendar"}
    if "school" in kinds:
        needed_modules.add("homeschool")
    if "discovery_activity" in kinds:
        needed_modules.add("discovery-lab")
    if "recipe" in kinds:
        needed_modules.add("recipes")
    if "chore_reservation" in kinds:
        needed_modules.add("chores")
    if "family_date" in kinds:
        needed_modules.add("family-tree")
    grants = _module_grants(session, actor_row, needed_modules)
    _require_module(grants, "calendar", manage=True)

    attendees = _extract_attendees(raw_links, event, attendee_member_ids)
    result: list[ValidatedLayerLink] = []

    school = next((link for link in raw_links if link["kind"] == "school"), None)
    if school is not None:
        if actor_row.role not in PARENT_ROLES:
            raise HTTPException(status_code=403, detail="Forbidden.")
        _require_module(grants, "homeschool", manage=True)
        students = school.get("student_member_ids")
        subjects = school.get("subject_ids", [])
        if (
            not isinstance(students, list)
            or not students
            or len(students) > 24
            or len(set(students)) != len(students)
            or not isinstance(subjects, list)
            or len(subjects) > 50
            or len(set(subjects)) != len(subjects)
        ):
            raise HTTPException(status_code=422, detail="Invalid school link.")
        if any(
            not isinstance(member_id, str) or not 1 <= len(member_id) <= 255
            for member_id in students
        ):
            raise HTTPException(status_code=422, detail="Invalid school link.")
        student_members = _calendar_members(
            session, household_id=household_id, member_ids=set(students)
        )
        if any(member.kind != "child" or member.child_id is None for member in student_members.values()):
            raise HTTPException(status_code=422, detail="School students must be child members.")
        child_ids = [student_members[member_id].child_id for member_id in students]
        if attendees is None:
            raise HTTPException(status_code=422, detail="School students require checked event attendees.")
        if not set(students).issubset(attendees):
            raise HTTPException(status_code=422, detail="School students must attend the event.")
        found_children = set(
            session.scalars(
                select(Child.id).where(
                    Child.household_id == household_id,
                    Child.id.in_(child_ids),
                    Child.active.is_(True),
                )
            )
        )
        if found_children != set(child_ids):
            raise HTTPException(status_code=404, detail="Calendar member not found.")
        try:
            subject_ids = [int(value) for value in subjects]
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail="Invalid school subjects.") from None
        if any(value <= 0 for value in subject_ids):
            raise HTTPException(status_code=422, detail="Invalid school subjects.")
        found_subjects = set(
            session.scalars(
                select(HomeschoolSubject.id).where(
                    HomeschoolSubject.household_id == household_id,
                    HomeschoolSubject.id.in_(subject_ids or [-1]),
                    HomeschoolSubject.active.is_(True),
                )
            )
        )
        if found_subjects != set(subject_ids):
            raise HTTPException(status_code=404, detail="School subject not found.")
        result.append(
            ValidatedLayerLink(
                kind="school",
                student_member_ids=students,
                subject_ids=[str(value) for value in subject_ids],
            )
        )

    discovery_links = [link for link in raw_links if link["kind"] == "discovery_activity"]
    if discovery_links:
        _require_module(grants, "discovery-lab", manage=False)
        discovery_ids = [link.get("source_id") for link in discovery_links]
        if any(not isinstance(value, str) or not value or len(value) > 80 for value in discovery_ids):
            raise HTTPException(status_code=422, detail="Invalid Discovery activity link.")
        entries = {entry["id"]: entry for entry in household_catalog(session, household_id)}
        if any(value not in entries for value in discovery_ids):
            raise HTTPException(status_code=404, detail="Discovery activity not found.")
        if attendees is None:
            raise HTTPException(status_code=422, detail="Discovery links require checked child attendees.")
        attendee_members = _calendar_members(
            session, household_id=household_id, member_ids=set(attendees)
        )
        target_children = {
            member.child_id
            for member in attendee_members.values()
            if member.kind == "child" and member.child_id is not None
        }
        if actor_row.role == UserRole.CHILD:
            if actor_row.child_id is None or target_children != {actor_row.child_id}:
                raise HTTPException(status_code=403, detail="Forbidden.")
        elif not target_children:
            raise HTTPException(status_code=422, detail="Discovery links require a child attendee.")
        found_children = set(
            session.scalars(
                select(Child.id).where(
                    Child.household_id == household_id,
                    Child.id.in_(target_children or {-1}),
                    Child.active.is_(True),
                )
            )
        )
        if found_children != target_children:
            raise HTTPException(status_code=404, detail="Calendar member not found.")
        overrides = {
            (row.child_id, row.exploration_id): row.enabled
            for row in session.scalars(
                select(DiscoveryExplorationAccess).where(
                    DiscoveryExplorationAccess.household_id == household_id,
                    DiscoveryExplorationAccess.child_id.in_(target_children or {-1}),
                    DiscoveryExplorationAccess.exploration_id.in_(discovery_ids),
                )
            )
        }
        package_grants = {
            (row.child_id, row.package_id): row
            for row in session.scalars(
                select(DiscoveryPackageGrant).where(
                    DiscoveryPackageGrant.household_id == household_id,
                    DiscoveryPackageGrant.child_id.in_(target_children or {-1}),
                    DiscoveryPackageGrant.package_id.in_(discovery_ids),
                )
            )
        }
        for source_id in discovery_ids:
            entry = entries[source_id]
            for child_id in target_children:
                if entry.get("package"):
                    grant = package_grants.get((child_id, source_id))
                    enabled = bool(
                        grant
                        and grant.enabled
                        and grant.version == entry["package"]["version"]
                    )
                else:
                    enabled = overrides.get((child_id, source_id), True)
                if not enabled:
                    raise HTTPException(status_code=403, detail="Discovery activity is not permitted.")
            result.append(
                ValidatedLayerLink(
                    kind="discovery_activity",
                    source_id=source_id,
                    label=entry["title"][:255],
                    source_revision=(entry.get("package") or {}).get("version"),
                )
            )

    recipe_links = [link for link in raw_links if link["kind"] == "recipe"]
    if recipe_links:
        if actor_row.role not in PARENT_ROLES:
            raise HTTPException(status_code=403, detail="Forbidden.")
        _require_module(grants, "recipes", manage=False)
        recipe_ids = _positive_source_ids(recipe_links, "recipe")
        rows = {
            row.id: row
            for row in session.scalars(
                select(Recipe).where(
                    Recipe.household_id == household_id,
                    Recipe.id.in_(recipe_ids),
                    Recipe.owner_user_id == actor_row.id,
                    Recipe.archived_at.is_(None),
                )
            )
        }
        if set(rows) != set(recipe_ids):
            raise HTTPException(status_code=404, detail="Recipe not found.")
        for recipe_id in recipe_ids:
            row = rows[recipe_id]
            result.append(
                ValidatedLayerLink(
                    kind="recipe",
                    source_id=str(recipe_id),
                    label=row.title,
                    source_revision=row.updated_at.isoformat(),
                )
            )

    chore_links = [link for link in raw_links if link["kind"] == "chore_reservation"]
    if chore_links:
        _require_module(grants, "chores", manage=False)
        chore_ids = _positive_source_ids(chore_links, "chore")
        rows = {
            row.id: row
            for row in session.scalars(
                select(Chore).where(
                    Chore.household_id == household_id,
                    Chore.id.in_(chore_ids),
                    Chore.archived_at.is_(None),
                )
            )
        }
        if set(rows) != set(chore_ids):
            raise HTTPException(status_code=404, detail="Chore not found.")
        if actor_row.role == UserRole.CHILD:
            if actor_row.child_id is None:
                raise HTTPException(status_code=403, detail="Forbidden.")
            restricted = set(
                session.scalars(
                    select(ChoreAllowedChild.chore_id)
                    .where(ChoreAllowedChild.chore_id.in_(chore_ids))
                    .distinct()
                )
            )
            allowed = set(
                session.scalars(
                    select(ChoreAllowedChild.chore_id).where(
                        ChoreAllowedChild.chore_id.in_(chore_ids),
                        ChoreAllowedChild.child_id == actor_row.child_id,
                    )
                )
            )
            rotation = set(
                session.scalars(
                    select(ChoreRotationMember.chore_id).where(
                        ChoreRotationMember.chore_id.in_(chore_ids),
                        ChoreRotationMember.child_id == actor_row.child_id,
                    )
                )
            )
            for chore_id, row in rows.items():
                if row.owner_user_id is not None or (
                    row.assignment_mode.value == "ROTATING" and chore_id not in rotation
                ) or (chore_id in restricted and chore_id not in allowed):
                    raise HTTPException(status_code=404, detail="Chore not found.")
        else:
            if any(
                row.owner_user_id is not None and row.owner_user_id != actor_row.id
                for row in rows.values()
            ):
                raise HTTPException(status_code=404, detail="Chore not found.")
        for chore_id in chore_ids:
            row = rows[chore_id]
            result.append(
                ValidatedLayerLink(
                    kind="chore_reservation",
                    source_id=str(chore_id),
                    label=row.name,
                    source_revision=_chore_revision(row),
                )
            )

    family_links = [link for link in raw_links if link["kind"] == "family_date"]
    if family_links:
        if actor_row.role not in PARENT_ROLES:
            raise HTTPException(status_code=403, detail="Forbidden.")
        _require_module(grants, "family-tree", manage=False)
        for link in family_links:
            source_id = link.get("source_id")
            match = FAMILY_DATE_RE.fullmatch(source_id) if isinstance(source_id, str) else None
            if match is None:
                raise HTTPException(status_code=422, detail="Invalid family date link.")
            source_kind, raw_id, field = match.groups()
            object_id = int(raw_id)
            if source_kind == "person" and field == "birth_date":
                row = session.execute(
                    select(
                        FamilyTreePerson.facts["display_name"].as_string(),
                        FamilyTreePerson.facts["first_name"].as_string(),
                        FamilyTreePerson.facts["last_name"].as_string(),
                        FamilyTreePerson.facts["birth_date"],
                        FamilyTreePerson.updated_at,
                    ).where(
                        FamilyTreePerson.id == object_id,
                        FamilyTreePerson.household_id == household_id,
                        FamilyTreePerson.archived_at.is_(None),
                        FamilyTreePerson.merged_into_person_id.is_(None),
                    )
                ).one_or_none()
                if row is None:
                    raise HTTPException(status_code=404, detail="Family date not found.")
                display, first, last, partial_date, updated_at = row
                label_name = display or " ".join(value for value in (first, last) if value) or "Family member"
                label = f"{label_name} birthday"[:255]
            elif source_kind == "partner" and field == "start_date":
                row = session.execute(
                    select(
                        FamilyTreePartnerEpisode.facts["start_date"],
                        FamilyTreePartnerEpisode.updated_at,
                    ).where(
                        FamilyTreePartnerEpisode.id == object_id,
                        FamilyTreePartnerEpisode.household_id == household_id,
                    )
                ).one_or_none()
                if row is None:
                    raise HTTPException(status_code=404, detail="Family date not found.")
                partial_date, updated_at = row
                label = "Family anniversary"
            else:
                raise HTTPException(status_code=422, detail="Invalid family date link.")
            if (
                not isinstance(partial_date, dict)
                or partial_date.get("precision") != "day"
                or not isinstance(partial_date.get("value"), str)
            ):
                raise HTTPException(status_code=422, detail="Family date requires a precise month and day.")
            try:
                date.fromisoformat(partial_date["value"])
            except ValueError:
                raise HTTPException(status_code=422, detail="Family date is invalid.") from None
            result.append(
                ValidatedLayerLink(
                    kind="family_date",
                    source_id=source_id,
                    label=label,
                    source_revision=updated_at.isoformat(),
                )
            )

    order = {
        "school": 0,
        "discovery_activity": 1,
        "recipe": 2,
        "chore_reservation": 3,
        "family_date": 4,
    }
    result.sort(key=lambda value: (order[value.kind], value.source_id or ""))
    return result


__all__ = [
    "chore_counts_for_display",
    "pack_links",
    "project_layers",
    "validate_links",
]
