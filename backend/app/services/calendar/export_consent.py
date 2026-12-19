"""Current-membership consent checks for child Calendar file exports."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMember
from app.models.calendar_export_consent import CalendarChildExportGrant
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.modules import MODULE_CALENDAR
from app.services.calendar.access import fail
from app.services.calendar.members import (
    actor_member,
    calendar_module_access,
    list_active_roster,
    resolve_person,
)
from app.services.modules import ModuleService


_PARENT_ROLES = {UserRole.PARENT_ADMIN, UserRole.PARENT}


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC)


def _grant_for_member(
    session: Session, *, household_id: int, member_id: str
) -> CalendarChildExportGrant | None:
    return session.get(
        CalendarChildExportGrant,
        {"household_id": household_id, "member_id": member_id},
    )


def _grant_is_current(
    session: Session,
    *,
    member: CalendarMember,
    grant: CalendarChildExportGrant | None,
) -> bool:
    if (
        grant is None
        or not grant.enabled
        or member.kind != "child"
        or member.active_until is not None
        or grant.membership_active_from != member.active_from
        or _utc(grant.updated_at) < _utc(member.updated_at)
        or grant.granting_parent_user_id is None
    ):
        return False
    child = session.get(Child, member.child_id)
    parent = session.get(User, grant.granting_parent_user_id)
    return bool(
        child is not None
        and child.active
        and parent is not None
        and parent.active
        and parent.household_id == member.household_id
        and parent.role in _PARENT_ROLES
        and ModuleService().can_access_module(
            session, parent, MODULE_CALENDAR, manage=True
        )
    )


def _pack_item(
    session: Session, *, member: CalendarMember
) -> dict[str, object]:
    grant = _grant_for_member(
        session, household_id=member.household_id, member_id=member.id
    )
    return {
        "member_id": member.id,
        "display_name": member.display_name,
        "allowed": _grant_is_current(session, member=member, grant=grant),
        "version": grant.version if grant is not None else 0,
    }


def list_export_consent(session: Session, *, actor: User) -> dict[str, object]:
    can_view, can_manage = calendar_module_access(session, actor)
    if not can_view:
        fail("forbidden", "Calendar access is disabled.", 403)
    if actor.role == UserRole.CHILD:
        members = [actor_member(session, actor)]
        can_manage = False
    elif actor.role in _PARENT_ROLES:
        members = [
            member
            for member in list_active_roster(session, actor=actor)
            if member.kind == "child"
        ]
    else:
        fail("forbidden", "Only household members may view export consent.", 403)
    result: dict[str, object] = {
        "can_manage": bool(can_manage and actor.role in _PARENT_ROLES),
        "items": [_pack_item(session, member=member) for member in members],
    }
    if actor.role in _PARENT_ROLES:
        result["actor_member_id"] = actor_member(session, actor).id
    return result


def export_consent_item(
    session: Session, *, actor: User, member_id: str
) -> dict[str, object]:
    member = resolve_person(session, actor, person_id=member_id, active_only=True)
    if member.kind != "child" or member.child_id is None:
        fail("not_found", "Calendar member not found.", 404)
    child = session.get(Child, member.child_id)
    if child is None or not child.active:
        fail("not_found", "Calendar member not found.", 404)
    return _pack_item(session, member=member)


def child_export_allowed(session: Session, *, actor: User) -> bool:
    if actor.role != UserRole.CHILD:
        return True
    can_view, _ = calendar_module_access(session, actor)
    if not can_view:
        return False
    member = actor_member(session, actor)
    grant = _grant_for_member(
        session, household_id=actor.household_id, member_id=member.id
    )
    return _grant_is_current(session, member=member, grant=grant)


def update_child_export_consent_no_commit(
    session: Session,
    *,
    actor: User,
    member_id: str,
    expected_version: int,
    enabled: bool,
) -> dict[str, object]:
    if actor.role not in _PARENT_ROLES:
        fail("forbidden", "Only a managing parent may change export consent.", 403)
    can_view, can_manage = calendar_module_access(session, actor)
    if not can_view or not can_manage:
        fail("forbidden", "Calendar management access is required.", 403)
    member = resolve_person(session, actor, person_id=member_id, active_only=True)
    if member.kind != "child" or member.child_id is None:
        fail("not_found", "Calendar member not found.", 404)
    child = session.get(Child, member.child_id)
    if child is None or not child.active:
        fail("not_found", "Calendar member not found.", 404)
    grant = _grant_for_member(
        session, household_id=actor.household_id, member_id=member.id
    )
    current_version = grant.version if grant is not None else 0
    if current_version != expected_version:
        fail(
            "stale_version",
            "Calendar export consent changed before this request.",
            409,
            current_version=current_version,
        )
    if grant is None and not enabled:
        return _pack_item(session, member=member)
    now = datetime.now(UTC)
    values = {
        "membership_active_from": member.active_from,
        "granting_parent_user_id": actor.id if enabled else None,
        "granting_parent_household_id": actor.household_id if enabled else None,
        "enabled": enabled,
        "updated_at": now,
    }
    if grant is None:
        try:
            with session.begin_nested():
                session.add(
                    CalendarChildExportGrant(
                        household_id=actor.household_id,
                        member_id=member.id,
                        version=1,
                        **values,
                    )
                )
                session.flush()
        except IntegrityError:
            current = _grant_for_member(
                session,
                household_id=actor.household_id,
                member_id=member.id,
            )
            fail(
                "stale_version",
                "Calendar export consent changed before this request.",
                409,
                current_version=current.version if current is not None else 0,
            )
    else:
        changed = session.execute(
            update(CalendarChildExportGrant)
            .where(
                CalendarChildExportGrant.household_id == actor.household_id,
                CalendarChildExportGrant.member_id == member.id,
                CalendarChildExportGrant.version == expected_version,
            )
            .values(**values, version=expected_version + 1)
            .execution_options(synchronize_session=False)
        )
        if changed.rowcount != 1:
            session.expire_all()
            current = _grant_for_member(
                session,
                household_id=actor.household_id,
                member_id=member.id,
            )
            fail(
                "stale_version",
                "Calendar export consent changed before this request.",
                409,
                current_version=current.version if current is not None else 0,
            )
        session.expire(grant)
    session.flush()
    return _pack_item(session, member=member)


__all__ = [
    "child_export_allowed",
    "export_consent_item",
    "list_export_consent",
    "update_child_export_consent_no_commit",
]
