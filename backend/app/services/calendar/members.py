from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime
from typing import Any, NoReturn
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMember, CalendarMemberWindow
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.modules import MODULE_CALENDAR
from app.services.modules import ModuleService
from app.services.calendar.membership_dates import (
    load_household_membership_zone,
    membership_day,
)


_ACCENTS = (
    "#6d5bd0",
    "#d85c8a",
    "#1f8a70",
    "#b36b00",
    "#3569a8",
    "#8b5a2b",
    "#7b4ab3",
    "#217a8a",
)


def _fail(code: str, message: str, status_code: int) -> NoReturn:
    from app.services.calendar.access import fail

    fail(code, message, status_code)


def _accent(kind: str, key: int) -> str:
    return _ACCENTS[(key * 5 + (0 if kind == "parent" else 3)) % len(_ACCENTS)]


def _identity_start(
    value: datetime | None, fallback: date, *, zone: ZoneInfo
) -> date:
    return membership_day(value, zone) if value is not None else fallback


def _set_member_values(member: CalendarMember, **values: Any) -> bool:
    changed = False
    for key, value in values.items():
        if getattr(member, key) != value:
            setattr(member, key, value)
            changed = True
    if changed:
        member.updated_at = datetime.now(UTC)
    return changed


def _safe_parent_labels(
    members: list[CalendarMember], parents: list[User]
) -> dict[int, str]:
    labels: dict[int, str] = {}
    reserved: set[str] = set()
    for member in members:
        label = member.display_name.strip()
        normalized = label.casefold()
        if (
            member.kind == "parent"
            and label
            and "@" not in label
            and normalized not in reserved
        ):
            reserved.add(normalized)
            if member.user_id is not None:
                labels[member.user_id] = label
    next_number = 1
    for user in sorted(
        parents,
        key=lambda item: (
            item.created_at.isoformat() if item.created_at is not None else "",
            item.id,
        ),
    ):
        if user.id in labels:
            continue
        while f"parent {next_number}" in reserved:
            next_number += 1
        label = f"Parent {next_number}"
        labels[user.id] = label
        reserved.add(label.casefold())
        next_number += 1
    return labels


def sync_household_members(
    session: Session,
    *,
    household_id: int,
    now: datetime | None = None,
) -> list[CalendarMember]:
    """Synchronize stable opaque members without exposing account identifiers."""

    zone = load_household_membership_zone(session, household_id=household_id)
    if zone is None:
        _fail("service_unavailable", "Household calendar timezone is invalid.", 503)
    current = membership_day(now or datetime.now(UTC), zone)
    members = list(
        session.scalars(
            select(CalendarMember).where(CalendarMember.household_id == household_id)
        )
    )
    windows = list(
        session.scalars(
            select(CalendarMemberWindow).where(
                CalendarMemberWindow.household_id == household_id
            )
        )
    )
    windows_by_member: dict[str, list[CalendarMemberWindow]] = defaultdict(list)
    for window in windows:
        windows_by_member[window.member_id].append(window)
    by_user = {member.user_id: member for member in members if member.user_id is not None}
    by_child = {member.child_id: member for member in members if member.child_id is not None}
    deactivated_user_ids: set[int] = set()
    deactivated_child_ids: set[int] = set()
    parents = list(
        session.scalars(
            select(User).where(
                User.household_id == household_id,
                User.role.in_((UserRole.PARENT_ADMIN, UserRole.PARENT)),
            )
        )
    )
    children = list(
        session.scalars(select(Child).where(Child.household_id == household_id))
    )
    parent_ids = {user.id for user in parents}
    child_ids = {child.id for child in children}
    parent_labels = _safe_parent_labels(members, parents)

    def known_start(member: CalendarMember, identity_created_at: datetime | None) -> date:
        if member.active_from is not None:
            return member.active_from
        history = windows_by_member.get(member.id, [])
        if history:
            return max(history, key=lambda row: row.active_from).active_from
        return _identity_start(identity_created_at, current, zone=zone)

    for member in members:
        identity_moved = (
            member.kind == "parent"
            and member.user_id is not None
            and member.user_id not in parent_ids
        ) or (
            member.kind == "child"
            and member.child_id is not None
            and member.child_id not in child_ids
        )
        if identity_moved and member.active_until is None:
            history = windows_by_member.get(member.id, [])
            _set_member_values(
                member,
                active_from=member.active_from
                or (
                    max(history, key=lambda row: row.active_from).active_from
                    if history
                    else current
                ),
                active_until=current,
            )
            if member.user_id is not None:
                deactivated_user_ids.add(member.user_id)
    for user in parents:
        member = by_user.get(user.id)
        if member is None:
            member = CalendarMember(
                household_id=household_id,
                kind="parent",
                user_id=user.id,
                display_name=parent_labels[user.id],
                accent=_accent("parent", user.id),
                active_from=_identity_start(user.created_at, current, zone=zone),
                active_until=None if user.active else current,
            )
            session.add(member)
            members.append(member)
            by_user[user.id] = member
        else:
            if not user.active and member.active_until is None:
                deactivated_user_ids.add(user.id)
            _set_member_values(
                member,
                display_name=parent_labels[user.id],
                active_from=(
                    current
                    if user.active and member.active_until is not None
                    else known_start(member, user.created_at)
                ),
                active_until=None if user.active else member.active_until or current,
            )
    for child in children:
        member = by_child.get(child.id)
        if member is None:
            member = CalendarMember(
                household_id=household_id,
                kind="child",
                child_id=child.id,
                display_name=child.name,
                accent=_accent("child", child.id),
                active_from=_identity_start(child.created_at, current, zone=zone),
                active_until=None if child.active else current,
            )
            session.add(member)
            members.append(member)
            by_child[child.id] = member
        else:
            if not child.active and member.active_until is None:
                deactivated_child_ids.add(child.id)
            _set_member_values(
                member,
                display_name=child.name,
                active_from=(
                    current
                    if child.active and member.active_until is not None
                    else known_start(member, child.created_at)
                ),
                active_until=None if child.active else member.active_until or current,
            )
    if deactivated_child_ids:
        deactivated_user_ids.update(
            session.scalars(
                select(User.id).where(
                    User.household_id == household_id,
                    User.child_id.in_(deactivated_child_ids),
                )
            )
        )
    session.flush()
    for member in members:
        history = windows_by_member.get(member.id, [])
        open_window = next(
            (window for window in history if window.active_until is None), None
        )
        if member.active_until is None:
            if open_window is None:
                same_day_window = next(
                    (
                        window
                        for window in sorted(
                            history,
                            key=lambda row: row.created_at,
                            reverse=True,
                        )
                        if window.active_until == (member.active_from or current)
                    ),
                    None,
                )
                if same_day_window is not None:
                    same_day_window.active_until = None
                    member.active_from = same_day_window.active_from
                else:
                    new_window = CalendarMemberWindow(
                        member_id=member.id,
                        household_id=household_id,
                        active_from=member.active_from or current,
                    )
                    session.add(new_window)
                    history.append(new_window)
        elif open_window is not None:
            open_window.active_until = member.active_until
        elif not history and member.active_from is not None:
            session.add(
                CalendarMemberWindow(
                    member_id=member.id,
                    household_id=household_id,
                    active_from=member.active_from,
                    active_until=member.active_until,
                )
            )
    session.flush()
    if deactivated_user_ids:
        from app.services.calendar.alerts import invalidate_calendar_alerts

        invalidate_calendar_alerts(
            session,
            household_id=household_id,
            user_ids=sorted(deactivated_user_ids),
            reason="membership_deactivated",
        )
    session.info.setdefault("calendar_roster_synced", set()).add(household_id)
    return members


def _ensure_household_members(session: Session, household_id: int) -> None:
    synced = session.info.setdefault("calendar_roster_synced", set())
    if household_id not in synced:
        sync_household_members(session, household_id=household_id)


def actor_member(session: Session, actor: User) -> CalendarMember:
    _ensure_household_members(session, actor.household_id)
    if actor.role == UserRole.CHILD:
        member = session.scalar(
            select(CalendarMember).where(
                CalendarMember.household_id == actor.household_id,
                CalendarMember.child_id == actor.child_id,
                CalendarMember.kind == "child",
            )
        )
    else:
        member = session.scalar(
            select(CalendarMember).where(
                CalendarMember.household_id == actor.household_id,
                CalendarMember.user_id == actor.id,
                CalendarMember.kind == "parent",
            )
        )
    if member is None or member.active_until is not None:
        _fail("not_found", "Calendar member not found.", 404)
    return member


def parse_person_id(value: str) -> str:
    if len(value) != 36 or value.count("-") != 4:
        _fail("not_found", "Calendar member not found.", 404)
    return value


def format_person_id(member: CalendarMember) -> str:
    return member.id


def resolve_person(
    session: Session,
    actor: User,
    *,
    person_id: str,
    active_only: bool = True,
) -> CalendarMember:
    parse_person_id(person_id)
    _ensure_household_members(session, actor.household_id)
    conditions = [
        CalendarMember.id == person_id,
        CalendarMember.household_id == actor.household_id,
    ]
    if active_only:
        conditions.append(CalendarMember.active_until.is_(None))
    member = session.scalar(select(CalendarMember).where(*conditions))
    if member is None:
        _fail("not_found", "Calendar member not found.", 404)
    return member


def list_active_roster(session: Session, *, actor: User) -> list[CalendarMember]:
    sync_household_members(session, household_id=actor.household_id)
    return list(
        session.scalars(
            select(CalendarMember)
            .where(
                CalendarMember.household_id == actor.household_id,
                CalendarMember.active_until.is_(None),
            )
            .order_by(CalendarMember.kind, CalendarMember.display_name, CalendarMember.id)
        )
    )


def calendar_module_access(session: Session, actor: User) -> tuple[bool, bool]:
    for module, can_manage in ModuleService().user_grants(session, actor):
        if module.key == MODULE_CALENDAR:
            return True, can_manage
    return False, False


def member_picker(session: Session, *, actor: User) -> dict:
    from app.services.calendar.access import member_picker_payload

    return member_picker_payload(session, actor=actor)
