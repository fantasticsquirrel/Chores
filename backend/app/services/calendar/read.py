"""Public Calendar read service facade."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, time, timedelta
from typing import Any, Sequence
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarEventTransportLeg, CalendarResource
from app.models.identity import User
from app.services.calendar.access import (
    calendar_module_access,
    can_view_event,
    fail,
    pack_event,
    resolve_person,
)
from app.services.calendar.read_busy import (
    fetch_household_busy_occurrences,
    find_event_occurrence,
)
from app.services.calendar.read_occurrences import (
    InternalOccurrence,
    fetch_household_events,
    fetch_household_occurrences,
    get_event_for_household,
)
from app.services.calendar.read_range import (
    MAX_PAGE,
    MAX_RANGE_DAYS,
    read_authorized_range,
)
from app.services.calendar.membership_dates import load_household_membership_zone
from app.services.calendar.school_backrefs import school_link_for_occurrence


@dataclass(frozen=True)
class InternalOccurrencePage:
    items: tuple[InternalOccurrence, ...]
    complete: bool
    checked_through: datetime


@dataclass(frozen=True)
class AuthorizedScheduleSubjects:
    member_ids: tuple[str, ...]
    resource_ids: tuple[str, ...]


def resolve_schedule_subjects(
    session: Session,
    actor: User,
    *,
    member_ids: Sequence[str],
    resource_ids: Sequence[str],
) -> AuthorizedScheduleSubjects:
    members = tuple(
        resolve_person(session, actor, person_id=value).id for value in member_ids
    )
    found = set(
        session.scalars(
            select(CalendarResource.id).where(
                CalendarResource.household_id == actor.household_id,
                CalendarResource.id.in_(tuple(resource_ids) or ("",)),
                CalendarResource.active.is_(True),
            )
        )
    )
    if found != set(resource_ids):
        fail("not_found", "Calendar resource not found.", 404)
    return AuthorizedScheduleSubjects(members, tuple(resource_ids))


def fetch_internal_occurrences(
    session: Session,
    actor: User,
    *,
    start_utc: datetime,
    end_utc: datetime,
    member_ids: Sequence[str],
    resource_ids: Sequence[str],
    exclude_event_id: str | None = None,
    limit: int = 2001,
) -> InternalOccurrencePage:
    module_access = calendar_module_access(session, actor)
    resolve_schedule_subjects(
        session, actor, member_ids=member_ids, resource_ids=resource_ids
    )
    rows = fetch_household_busy_occurrences(
        session,
        household_id=actor.household_id,
        range_start=start_utc,
        range_end=end_utc,
        person_ids=member_ids,
        resource_ids=resource_ids,
        exclude_event_id=exclude_event_id,
        limit=limit,
    )
    event_ids = {row.effective_event_id for row in rows}
    events = {
        event.id: event
        for event in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == actor.household_id,
                CalendarEvent.id.in_(event_ids or {""}),
            )
        )
    }
    authorized: list[InternalOccurrence] = []
    for row in rows:
        visible = can_view_event(
            session,
            event=events[row.effective_event_id],
            actor=actor,
            occurrence_start=row.start_utc,
            module_access=module_access,
        )
        authorized.append(
            InternalOccurrence(
                **{
                    **row.__dict__,
                    "title": row.title if visible else None,
                    "can_reveal": visible,
                }
            )
        )
    return InternalOccurrencePage(tuple(authorized), True, end_utc)


def _display_value(value: datetime, zone: ZoneInfo, *, all_day: bool) -> str:
    local = value.astimezone(zone)
    return (
        local.date().isoformat()
        if all_day
        else local.replace(tzinfo=None).isoformat(timespec="minutes")
    )


def pack_occurrence(
    session: Session,
    *,
    event: CalendarEvent,
    occurrence: InternalOccurrence,
    actor: User,
    has_conflict: bool = False,
    module_access: tuple[bool, bool] | None = None,
    link_bundle: dict[str, Any] | None = None,
) -> dict[str, Any]:
    effective = (
        event
        if occurrence.effective_event_id == event.id
        else get_event_for_household(
            session,
            household_id=event.household_id,
            event_id=occurrence.effective_event_id,
            include_deleted=True,
        )
    )
    if link_bundle is None:
        from app.services.calendar.layers import pack_links

        link_bundle = pack_links(
            session,
            household_id=effective.household_id,
            identity=actor,
            event_ids=[effective.id],
        ).get(effective.id, {"source_links": []})
    school_link = school_link_for_occurrence(
        link_bundle.get("school_link"),
        start_utc=occurrence.start_utc,
        end_utc=occurrence.end_utc,
        household_zone=load_household_membership_zone(
            session, household_id=effective.household_id
        ),
    )
    occurrence_links = {
        **link_bundle,
        **({"school_link": school_link} if school_link is not None else {}),
    }
    if school_link is None:
        occurrence_links.pop("school_link", None)
    packed = pack_event(
        session,
        event=effective,
        actor=actor,
        include_private=False,
        module_access=module_access,
        link_bundle=occurrence_links,
    )
    zone = ZoneInfo(effective.timezone)
    start_date = occurrence.start_utc.astimezone(zone).date()
    end_local = occurrence.end_utc.astimezone(zone)
    end_date = end_local.date()
    if not effective.all_day and end_local.time() != time.min:
        end_date += timedelta(days=1)
    driver_ids = tuple(
        session.scalars(
            select(CalendarEventTransportLeg.driver_member_id).where(
                CalendarEventTransportLeg.event_id == effective.id,
                CalendarEventTransportLeg.household_id == effective.household_id,
            )
        )
    )
    return {
        "event_id": event.id,
        "event_version": event.version,
        "original_occurrence_key": occurrence.original_occurrence_key,
        "original_start_local": (
            event.start_local
            if event.recurrence_json is None
            else occurrence.original_occurrence_key
        ),
        "display_start": _display_value(
            occurrence.start_utc, zone, all_day=effective.all_day
        ),
        "display_end": _display_value(
            occurrence.end_utc, zone, all_day=effective.all_day
        ),
        "display_start_date": start_date.isoformat(),
        "display_end_date_exclusive": end_date.isoformat(),
        "timezone": effective.timezone,
        "all_day": effective.all_day,
        "title": occurrence.title or effective.title,
        "scope": effective.scope,
        "status": effective.status,
        "busy_mode": effective.busy_mode,
        **({"color": effective.color} if effective.color else {}),
        "tags": packed["tags"],
        "participant_member_ids": occurrence.participant_ids,
        "viewer_member_ids": tuple(item["member_id"] for item in packed["viewers"]),
        "driver_member_ids": driver_ids,
        "has_conflict": has_conflict,
        "source_kinds": ["event"],
        **({"school_link": packed["school_link"]} if "school_link" in packed else {}),
        "allowed_actions": packed["allowed_actions"],
    }


__all__ = [
    "AuthorizedScheduleSubjects",
    "InternalOccurrence",
    "InternalOccurrencePage",
    "MAX_PAGE",
    "MAX_RANGE_DAYS",
    "fetch_household_busy_occurrences",
    "fetch_household_events",
    "fetch_household_occurrences",
    "fetch_internal_occurrences",
    "find_event_occurrence",
    "get_event_for_household",
    "pack_occurrence",
    "read_authorized_range",
    "resolve_schedule_subjects",
]
