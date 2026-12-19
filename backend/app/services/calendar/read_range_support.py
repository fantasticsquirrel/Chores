"""Bulk authorization context and bound cursors for Calendar ranges."""

from __future__ import annotations

import base64
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
import hashlib
import json
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarMember,
    CalendarMemberWindow,
)
from app.models.enums import UserRole
from app.models.identity import Child, Household, User
from app.services.calendar.access import fail
from app.services.calendar.membership_dates import membership_day, membership_zone
from app.services.calendar.read_projection import (
    EventReadProjection,
    RangeReadProjection,
    ReservationReadProjection,
    TransportReadProjection,
)


@dataclass(frozen=True)
class BatchAccess:
    can_view: bool
    can_manage: bool
    actor_member_id: str
    module_can_manage: bool


@dataclass
class RangeContext:
    events: dict[str, EventReadProjection]
    grants: dict[str, set[str]]
    participants: dict[str, set[str]]
    drivers: dict[str, tuple[str, ...]]
    transport_legs: dict[str, tuple[TransportReadProjection, ...]]
    reservations: dict[str, tuple[ReservationReadProjection, ...]]
    member_kinds: dict[str, str]
    active_member_ids: set[str]
    school_eligible_member_ids: set[str]
    actor_member: CalendarMember
    actor_role: UserRole
    actor_windows: tuple[CalendarMemberWindow, ...]
    membership_zone: ZoneInfo | None
    module_access: tuple[bool, bool]
    school_module_access: tuple[bool, bool]


def utc_value(value: datetime) -> datetime:
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC)


def load_range_context(
    session: Session,
    *,
    identity: User,
    projection: RangeReadProjection,
    module_access: tuple[bool, bool],
    school_module_access: tuple[bool, bool] = (False, False),
) -> RangeContext:
    actor_row = session.execute(
        select(CalendarMember, Household.timezone)
        .join(Household, Household.id == CalendarMember.household_id)
        .where(
            CalendarMember.household_id == identity.household_id,
            CalendarMember.active_until.is_(None),
            (
                CalendarMember.child_id == identity.child_id
                if identity.role == UserRole.CHILD
                else CalendarMember.user_id == identity.id
            ),
        )
    ).one_or_none()
    if actor_row is None:
        fail("not_found", "Calendar member not found.", 404)
    actor_member, household_timezone = actor_row
    participants = {
        event_id: {row.member_id for row in rows}
        for event_id, rows in projection.participants.items()
    }
    drivers: dict[str, list[str]] = defaultdict(list)
    for event_id, legs in projection.transport_legs.items():
        for leg in legs:
            if leg.driver_member_id not in drivers[event_id]:
                drivers[event_id].append(leg.driver_member_id)
    involved = {
        member_id
        for event in projection.events.values()
        for member_id in (
            projection.grants.get(event.id, set())
            | participants.get(event.id, set())
            | {event.created_by_member_id, event.organizer_member_id}
        )
    }
    members = list(
        session.execute(
            select(
                CalendarMember.id,
                CalendarMember.kind,
                CalendarMember.active_until,
                CalendarMember.child_id,
                Child.active.label("child_active"),
            )
            .outerjoin(
                Child,
                (Child.id == CalendarMember.child_id)
                & (Child.household_id == CalendarMember.household_id),
            )
            .where(
                CalendarMember.household_id == identity.household_id,
                CalendarMember.id.in_(involved | {actor_member.id}),
            )
        )
    )
    windows = tuple(
        session.scalars(
            select(CalendarMemberWindow).where(
                CalendarMemberWindow.household_id == identity.household_id,
                CalendarMemberWindow.member_id == actor_member.id,
            )
        )
    )
    return RangeContext(
        events=projection.events,
        grants=projection.grants,
        participants=participants,
        drivers={key: tuple(value) for key, value in drivers.items()},
        transport_legs=projection.transport_legs,
        reservations=projection.reservations,
        member_kinds={row.id: row.kind for row in members},
        active_member_ids={row.id for row in members if row.active_until is None},
        school_eligible_member_ids={
            row.id
            for row in members
            if row.kind == "child"
            and row.active_until is None
            and row.child_id is not None
            and row.child_active is True
        },
        actor_member=actor_member,
        actor_role=identity.role,
        actor_windows=windows,
        membership_zone=membership_zone(household_timezone),
        module_access=module_access,
        school_module_access=school_module_access,
    )


def event_batch_access(
    context: RangeContext,
    *,
    event: EventReadProjection,
    actor: User,
    occurrence_start: datetime,
) -> BatchAccess:
    mine = context.actor_member.id
    viewers = context.grants.get(event.id, set())
    participants = context.participants.get(event.id, set())
    creator = mine == event.created_by_member_id
    owner = creator or mine == event.organizer_member_id
    child_created = context.member_kinds.get(event.created_by_member_id) == "child"
    child_included = False
    if event.scope == "family":
        membership_date = (
            membership_day(occurrence_start, context.membership_zone)
            if context.membership_zone is not None
            else None
        )
        can_view = (
            any(
                membership_date is not None
                and membership_date >= window.active_from
                and (
                    window.active_until is None
                    or membership_date < window.active_until
                )
                for window in context.actor_windows
            )
            if context.actor_windows
            else (
                membership_date is not None
                and (
                    context.actor_member.active_from is None
                    or membership_date >= context.actor_member.active_from
                )
                and (
                    context.actor_member.active_until is None
                    or membership_date < context.actor_member.active_until
                )
            )
        )
    elif event.scope == "personal":
        can_view = owner or (actor.role != UserRole.CHILD and child_created)
    else:
        if actor.role != UserRole.CHILD:
            child_included = any(
                member_id in context.active_member_ids
                and context.member_kinds.get(member_id) == "child"
                for member_id in (
                    viewers
                    | participants
                    | {event.created_by_member_id, event.organizer_member_id}
                )
            )
        can_view = mine in viewers or mine in participants or owner or (
            actor.role != UserRole.CHILD and child_included
        )
    module_view, module_manage = context.module_access
    can_view = bool(module_view and can_view)
    if actor.role == UserRole.CHILD:
        object_manage = event.scope == "personal" and creator
    elif event.scope == "personal":
        object_manage = owner or child_created
    elif event.scope == "family":
        object_manage = True
    else:
        object_manage = owner or child_included
    return BatchAccess(
        can_view=can_view,
        can_manage=bool(can_view and module_manage and object_manage),
        actor_member_id=mine,
        module_can_manage=bool(module_manage),
    )


def cursor_fingerprint(
    *,
    identity: User,
    range_start: datetime,
    range_end: datetime,
    filters: dict[str, Any],
) -> str:
    raw = json.dumps(
        {
            "actor": identity.id,
            "household": identity.household_id,
            "start": utc_value(range_start).isoformat(),
            "end": utc_value(range_end).isoformat(),
            "filters": filters,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(raw).hexdigest()[:24]


def decode_range_cursor(
    cursor: str | None, fingerprint: str
) -> tuple[datetime, str, str] | None:
    if cursor is None:
        return None
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        value = json.loads(raw)
        if not isinstance(value, list) or len(value) != 5:
            raise ValueError
        version, bound, instant, event_id, occurrence_key = value
        parsed = datetime.fromisoformat(instant)
        if version != 1 or bound != fingerprint or parsed.tzinfo is None:
            raise ValueError
        return parsed.astimezone(UTC), str(event_id), str(occurrence_key)
    except (ValueError, TypeError, UnicodeError, json.JSONDecodeError):
        fail("validation_error", "Calendar cursor is invalid.", 422)


def encode_range_cursor(key: tuple[datetime, str, str], fingerprint: str) -> str:
    raw = json.dumps(
        [1, fingerprint, key[0].isoformat(), key[1], key[2]],
        separators=(",", ":"),
    ).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


__all__ = [
    "BatchAccess",
    "RangeContext",
    "cursor_fingerprint",
    "decode_range_cursor",
    "encode_range_cursor",
    "event_batch_access",
    "load_range_context",
    "utc_value",
]
