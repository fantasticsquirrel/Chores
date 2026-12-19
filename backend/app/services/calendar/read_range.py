"""Authorization-aware, filter-first Calendar range projection."""
from __future__ import annotations
from datetime import datetime, time, timedelta
from typing import Any, Sequence
from zoneinfo import ZoneInfo
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.models.calendar import (
    CalendarMember,
    CalendarResource,
)
from app.models.enums import UserRole
from app.models.identity import User
from app.services.calendar.access import fail
from app.services.calendar.allowed_actions import event_allowed_actions
from app.services.calendar.layers import pack_links
from app.services.calendar.layers_access import module_grants
from app.services.calendar.read_conflicts import occurrence_conflict_keys
from app.services.calendar.read_bounded_range import (
    open_sqlite_read_snapshot,
    plan_bounded_range,
    should_open_bounded_snapshot,
)
from app.services.calendar.read_occurrences import (
    InternalOccurrence,
    fetch_household_occurrences,
)
from app.services.calendar.read_projection import (
    EventReadProjection,
    load_range_read_projection,
)
from app.services.calendar.read_range_support import (
    BatchAccess,
    RangeContext,
    cursor_fingerprint,
    decode_range_cursor,
    encode_range_cursor,
    event_batch_access,
    load_range_context,
    utc_value,
)
from app.services.calendar.school_backrefs import school_link_for_occurrence
MAX_RANGE_DAYS = 62
MAX_PAGE = 500
def _display_value(value: datetime, zone: ZoneInfo, *, all_day: bool) -> str:
    local = value.astimezone(zone)
    return (
        local.date().isoformat()
        if all_day
        else local.replace(tzinfo=None).isoformat(timespec="minutes")
    )
def pack_range_occurrence(
    *,
    root_event: EventReadProjection,
    event: EventReadProjection,
    occurrence: InternalOccurrence,
    access: BatchAccess,
    context: RangeContext,
    link_bundle: dict[str, Any],
    has_conflict: bool,
) -> dict[str, Any]:
    zone = ZoneInfo(event.timezone)
    start_date = occurrence.start_utc.astimezone(zone).date()
    end_local = occurrence.end_utc.astimezone(zone)
    end_date = end_local.date()
    if not event.all_day and end_local.time() != time.min:
        end_date += timedelta(days=1)
    school_link = school_link_for_occurrence(
        link_bundle.get("school_link"),
        start_utc=occurrence.start_utc,
        end_utc=occurrence.end_utc,
        household_zone=context.membership_zone,
    )
    return {
        "event_id": root_event.id,
        "event_version": root_event.version,
        "original_occurrence_key": occurrence.original_occurrence_key,
        "original_start_local": (
            root_event.start_local
            if root_event.recurrence_json is None
            else occurrence.original_occurrence_key
        ),
        "display_start": _display_value(
            occurrence.start_utc, zone, all_day=event.all_day
        ),
        "display_end": _display_value(
            occurrence.end_utc, zone, all_day=event.all_day
        ),
        "display_start_date": start_date.isoformat(),
        "display_end_date_exclusive": end_date.isoformat(),
        "timezone": event.timezone,
        "all_day": event.all_day,
        "title": occurrence.title or event.title,
        "scope": event.scope,
        "status": event.status,
        "busy_mode": event.busy_mode,
        **({"color": event.color} if event.color else {}),
        "tags": list(event.tags),
        "participant_member_ids": occurrence.participant_ids,
        "viewer_member_ids": tuple(sorted(context.grants.get(event.id, set()))),
        "driver_member_ids": context.drivers.get(event.id, ()),
        "has_conflict": has_conflict,
        "source_kinds": ["event"],
        **({"school_link": school_link} if school_link is not None else {}),
        "allowed_actions": event_allowed_actions(
            role=context.actor_role,
            scope=event.scope,
            status=event.status,
            deleted=event.deleted_at is not None,
            can_view=access.can_view,
            can_manage=access.can_manage,
            module_can_manage=access.module_can_manage,
            actor_member_id=access.actor_member_id,
            creator_member_id=event.created_by_member_id,
            participant_member_ids=context.participants.get(event.id, set()),
            school_module_can_manage=context.school_module_access[1],
            school_eligible_member_ids=context.school_eligible_member_ids,
        ),
    }


def read_authorized_range(
    session: Session,
    *,
    identity: User,
    range_start: datetime,
    range_end: datetime,
    person_ids: Sequence[str] | None = None,
    resource_ids: Sequence[str] | None = None,
    member_match: str = "any",
    include_visible_to: bool = False,
    layers: Sequence[str] | None = None,
    scopes: Sequence[str] | None = None,
    tags: Sequence[str] | None = None,
    statuses: Sequence[str] | None = None,
    busy_modes: Sequence[str] | None = None,
    conflict: bool | None = None,
    location_query: str | None = None,
    homeschool_only: bool = False,
    query: str | None = None,
    cursor: str | None = None,
    limit: int = MAX_PAGE,
) -> dict[str, Any]:
    # HTTP callers enforce the 62-local-day contract before conversion. Allow
    # the small UTC duration shift introduced by a DST transition here.
    if range_start >= range_end or range_end - range_start > timedelta(
        days=MAX_RANGE_DAYS, hours=4
    ):
        fail("range_too_large", "Calendar ranges may span at most 62 days.", 422)
    if limit < 1 or limit > MAX_PAGE:
        fail("validation_error", "Limit must be between 1 and 500.", 422)
    if member_match not in {"any", "together", "only"}:
        fail("validation_error", "Unsupported member matching mode.", 422)
    if layers is not None and "events" not in layers:
        return {"occurrences": [], "next_cursor": None}
    include_deleted = bool(statuses and "deleted" in statuses)
    include_cancelled = not statuses or "cancelled" in statuses
    bounded_candidate = should_open_bounded_snapshot(
        session,
        household_id=identity.household_id,
        range_start=range_start,
        range_end=range_end,
        include_deleted=include_deleted,
        include_cancelled=include_cancelled,
        limit=limit,
    )
    snapshot = open_sqlite_read_snapshot(session) if bounded_candidate else None
    grants = module_grants(session, identity, {"calendar", "homeschool"})
    module_access = grants.get("calendar", (False, False))
    if not module_access[0]:
        fail("forbidden", "Calendar access is disabled.", 403)
    homeschool_authorized = bool(
        identity.role in {UserRole.PARENT, UserRole.PARENT_ADMIN}
        and grants.get("homeschool", (False, False))[0]
    )
    if homeschool_only and not homeschool_authorized:
        return {"occurrences": [], "next_cursor": None}
    if person_ids:
        found_people = set(
            session.scalars(
                select(CalendarMember.id).where(
                    CalendarMember.household_id == identity.household_id,
                    CalendarMember.active_until.is_(None),
                    CalendarMember.id.in_(tuple(person_ids)),
                )
            )
        )
        if found_people != set(person_ids):
            fail("not_found", "Calendar member not found.", 404)
    if resource_ids:
        found_resources = set(
            session.scalars(
                select(CalendarResource.id).where(
                    CalendarResource.household_id == identity.household_id,
                    CalendarResource.active.is_(True),
                    CalendarResource.id.in_(tuple(resource_ids)),
                )
            )
        )
        if found_resources != set(resource_ids):
            fail("not_found", "Calendar resource not found.", 404)
    normalized_filters = {
        "people": sorted(set(person_ids or ())),
        "resources": sorted(set(resource_ids or ())),
        "member_match": member_match,
        "include_visible_to": include_visible_to,
        "layers": sorted(set(layers or ())),
        "scopes": sorted(set(scopes or ())),
        "tags": sorted({value.casefold() for value in tags or ()}),
        "statuses": sorted(set(statuses or ())),
        "busy_modes": sorted(set(busy_modes or ())),
        "conflict": conflict,
        "location": location_query.casefold() if location_query else None,
        "homeschool_only": homeschool_only,
        "query": query.casefold() if query else None,
    }
    fingerprint = cursor_fingerprint(
        identity=identity,
        range_start=range_start,
        range_end=range_end,
        filters=normalized_filters,
    )
    cursor_key = decode_range_cursor(cursor, fingerprint)
    plan = (
        plan_bounded_range(
            session,
            household_id=identity.household_id,
            range_start=range_start,
            range_end=range_end,
            include_deleted=include_deleted,
            include_cancelled=include_cancelled,
            cursor_key=cursor_key,
            limit=limit,
            snapshot=snapshot,
        )
        if bounded_candidate
        else None
    )
    requested_people = set(person_ids or ())
    requested_resources = set(resource_ids or ())
    requested_tags = {value.casefold() for value in tags or ()}
    needle = query.casefold() if query else None
    location_needle = location_query.casefold() if location_query else None
    projection_range_start = plan.range_start if plan is not None else range_start
    projection_range_end = plan.range_end if plan is not None else range_end
    while True:
        projection = load_range_read_projection(
            session,
            household_id=identity.household_id,
            range_start=range_start,
            range_end=range_end,
            include_deleted=include_deleted,
            include_cancelled=include_cancelled,
            limit=10001,
            include_grants=True,
            selection_range_start=projection_range_start,
            selection_range_end=projection_range_end,
            empty_relations_proof=(
                plan.empty_relations_proof if plan is not None else None
            ),
        )
        internal = fetch_household_occurrences(
            session,
            household_id=identity.household_id,
            range_start=range_start,
            range_end=range_end,
            include_deleted=include_deleted,
            include_cancelled=include_cancelled,
            limit=10000,
            projection=projection,
        )
        context = load_range_context(
            session,
            identity=identity,
            projection=projection,
            module_access=module_access,
            school_module_access=grants.get("homeschool", (False, False)),
        )
        conflicts = occurrence_conflict_keys(internal, context)
        matches: list[
            tuple[
                tuple[datetime, str, str],
                EventReadProjection,
                EventReadProjection,
                InternalOccurrence,
                BatchAccess,
                bool,
            ]
        ] = []
        for occurrence in internal:
            key = (
                utc_value(occurrence.start_utc),
                occurrence.event_id,
                occurrence.original_occurrence_key,
            )
            if cursor_key is not None and key <= cursor_key:
                continue
            root_event = context.events[occurrence.event_id]
            event = context.events[occurrence.effective_event_id]
            access = event_batch_access(
                context,
                event=event,
                actor=identity,
                occurrence_start=occurrence.start_utc,
            )
            if not access.can_view:
                continue
            if requested_resources:
                effective_resources = {
                    row.resource_id
                    for row in context.reservations.get(event.id, ())
                }
                effective_resources.update(
                    resource_id
                    for leg in context.transport_legs.get(event.id, ())
                    for resource_id in leg.resource_ids
                )
                if not requested_resources.intersection(effective_resources):
                    continue
            if scopes and event.scope not in scopes:
                continue
            if statuses and event.status not in statuses:
                continue
            if busy_modes and event.busy_mode not in busy_modes:
                continue
            event_tags = {value.casefold() for value in event.tags}
            if requested_tags and not requested_tags.intersection(event_tags):
                continue
            if location_needle and location_needle not in (event.place or "").casefold():
                continue
            if homeschool_only and (
                event.school_link_json is None
                or event.status in {"cancelled", "deleted"}
            ):
                continue
            has_conflict = key in conflicts
            if conflict is not None and has_conflict is not conflict:
                continue
            if requested_people:
                attendees = set(occurrence.participant_ids) | set(
                    context.drivers.get(event.id, ())
                )
                candidate_people = set(attendees)
                if include_visible_to:
                    candidate_people.update(context.grants.get(event.id, set()))
                if member_match == "any" and not requested_people.intersection(
                    candidate_people
                ):
                    continue
                if member_match == "together" and not requested_people.issubset(
                    candidate_people
                ):
                    continue
                if member_match == "only" and attendees != requested_people:
                    continue
            if needle and not any(
                needle in (value or "").casefold()
                for value in (
                    event.title,
                    event.description,
                    event.place,
                    " ".join(event.tags),
                )
            ):
                continue
            matches.append((key, root_event, event, occurrence, access, has_conflict))
            if len(matches) > limit:
                break
        if (
            plan is not None
            and plan.may_have_more_after_slice
            and len(matches) <= limit
        ):
            plan = None
            projection_range_start = range_start
            projection_range_end = range_end
            continue
        break
    page = matches[:limit]
    next_cursor = (
        encode_range_cursor(page[-1][0], fingerprint)
        if len(matches) > limit and page
        else None
    )
    page_ids = list(
        dict.fromkeys(
            event.id
            for _, _, event, _, _, _ in page
            if homeschool_authorized and event.school_link_json is not None
        )
    )
    link_bundles = (
        pack_links(
            session,
            household_id=identity.household_id,
            identity=identity,
            event_ids=page_ids,
        )
        if page_ids
        else {}
    )
    return {
        "occurrences": [
            pack_range_occurrence(
                root_event=root_event,
                event=event,
                occurrence=occurrence,
                access=access,
                context=context,
                link_bundle=link_bundles.get(event.id, {"source_links": []}),
                has_conflict=has_conflict,
            )
            for _, root_event, event, occurrence, access, has_conflict in page
        ],
        "next_cursor": next_cursor,
    }


__all__ = ["MAX_PAGE", "MAX_RANGE_DAYS", "pack_range_occurrence", "read_authorized_range"]
