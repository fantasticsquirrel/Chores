from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import hashlib
import json
from typing import Any, Mapping, Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from icalendar import Calendar, Event
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarRecurrenceException
from app.models.enums import UserRole
from app.models.identity import User
from app.services.calendar.access import (
    actor_member,
    fail,
    require_event_view,
)
from app.services.calendar.export_consent import child_export_allowed
from app.services.calendar.read import get_event_for_household, read_authorized_range


MAX_EXPORT_ITEMS = 500


def _aware_local(value: str, timezone: str, choice: str | None = None) -> datetime:
    local = datetime.fromisoformat(value)
    return local.replace(tzinfo=ZoneInfo(timezone), fold=1 if choice == "later" else 0)


def _event_uid(event: CalendarEvent) -> str:
    material = event.source_uid or event.id
    digest = hashlib.sha256(
        f"calendar-ics-export-uid-v1\0{material}".encode()
    ).hexdigest()
    return f"{digest}@calendar.family-manager.local"


def _rrule(value: Mapping[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {
        "FREQ": value["frequency"].upper(),
        "INTERVAL": value.get("interval", 1),
    }
    byday = list(value.get("weekdays", []))
    ordinal = value.get("ordinal_weekday")
    if ordinal:
        byday.append(f"{ordinal['ordinal']}{ordinal['weekday']}")
    if byday:
        result["BYDAY"] = byday
    if value.get("month_days"):
        result["BYMONTHDAY"] = value["month_days"]
    if value.get("months"):
        result["BYMONTH"] = value["months"]
    end = value.get("end", {"kind": "never"})
    if end["kind"] == "after_count":
        result["COUNT"] = end["count"]
    elif end["kind"] == "on_date":
        result["UNTIL"] = date.fromisoformat(end["date"])
    return result


def _add_times(component: Event, event: CalendarEvent) -> None:
    if event.all_day:
        component.add("dtstart", date.fromisoformat(event.start_local))
        component.add("dtend", date.fromisoformat(event.end_local))
        return
    component.add(
        "dtstart",
        _aware_local(event.start_local, event.timezone, event.start_offset_choice),
    )
    component.add(
        "dtend",
        _aware_local(event.end_local, event.timezone, event.end_offset_choice),
    )


def _base_component(
    event: CalendarEvent, uid: str, *, include_description: bool = True
) -> Event:
    component = Event()
    component.add("uid", uid)
    updated = event.updated_at
    if updated.tzinfo is None:
        updated = updated.replace(tzinfo=UTC)
    component.add("dtstamp", updated.astimezone(UTC))
    component.add("summary", event.title)
    _add_times(component, event)
    if include_description and event.description:
        component.add("description", event.description)
    if event.status == "cancelled":
        component.add("status", "CANCELLED")
    elif event.status == "tentative":
        component.add("status", "TENTATIVE")
    else:
        component.add("status", "CONFIRMED")
    return component


def _child_occurrence_component(
    event: CalendarEvent, occurrence: Mapping[str, Any]
) -> Event:
    material = (
        f"{_event_uid(event)}\0{occurrence['original_occurrence_key']}"
    )
    uid = (
        hashlib.sha256(material.encode()).hexdigest()
        + "@calendar.family-manager.local"
    )
    component = Event()
    component.add("uid", uid)
    updated = event.updated_at.replace(tzinfo=event.updated_at.tzinfo or UTC)
    component.add("dtstamp", updated.astimezone(UTC))
    component.add("summary", occurrence["title"])
    if occurrence["all_day"]:
        component.add("dtstart", date.fromisoformat(occurrence["display_start"]))
        component.add("dtend", date.fromisoformat(occurrence["display_end"]))
    else:
        component.add(
            "dtstart",
            _aware_local(
                occurrence["display_start"], occurrence["timezone"]
            ),
        )
        component.add(
            "dtend",
            _aware_local(occurrence["display_end"], occurrence["timezone"]),
        )
    component.add(
        "status",
        "CANCELLED"
        if occurrence["status"] == "cancelled"
        else "TENTATIVE"
        if occurrence["status"] == "tentative"
        else "CONFIRMED",
    )
    return component


def _original_value(event: CalendarEvent, key: str) -> date | datetime:
    if event.all_day:
        return date.fromisoformat(key[:10])
    local_key = key
    if len(key) == 10:
        start_time = datetime.fromisoformat(event.start_local).time().isoformat()
        local_key = f"{key}T{start_time}"
    return _aware_local(local_key, event.timezone, event.start_offset_choice)


def _add_recurrence(component: Event, event: CalendarEvent) -> None:
    if not event.recurrence_json:
        return
    try:
        rule = json.loads(event.recurrence_json)
    except (TypeError, ValueError):
        fail("service_unavailable", "Stored recurrence is invalid.", 503)
    component.add("rrule", _rrule(rule))
    excluded = [_original_value(event, value) for value in rule.get("excluded_dates", [])]
    additional = [_original_value(event, value) for value in rule.get("additional_dates", [])]
    if excluded:
        component.add("exdate", excluded)
    if additional:
        component.add("rdate", additional)


def _exception_components(
    session: Session,
    *,
    event: CalendarEvent,
    identity: User,
    uid: str,
) -> list[Event]:
    rows = list(
        session.scalars(
            select(CalendarRecurrenceException)
            .where(
                CalendarRecurrenceException.household_id == event.household_id,
                CalendarRecurrenceException.event_id == event.id,
            )
            .order_by(CalendarRecurrenceException.original_occurrence_key)
        )
    )
    result: list[Event] = []
    for row in rows:
        original = _original_value(event, row.original_occurrence_key)
        if row.action == "cancel":
            component = Event()
            component.add("uid", uid)
            component.add("dtstamp", event.updated_at.replace(tzinfo=event.updated_at.tzinfo or UTC))
            component.add("recurrence-id", original)
            component.add("dtstart", original)
            if event.all_day:
                duration = date.fromisoformat(event.end_local) - date.fromisoformat(event.start_local)
            else:
                duration = datetime.fromisoformat(event.end_local) - datetime.fromisoformat(event.start_local)
            component.add("dtend", original + duration)
            component.add("status", "CANCELLED")
            component.add("summary", event.title)
            result.append(component)
            continue
        if not row.override_event_id:
            continue
        override = get_event_for_household(
            session,
            household_id=event.household_id,
            event_id=row.override_event_id,
            include_deleted=False,
        )
        require_event_view(session, event=override, actor=identity)
        component = _base_component(override, uid)
        component.add("recurrence-id", original)
        result.append(component)
    return result


def _status_filter(
    requested: Sequence[str] | None, include_cancelled: bool
) -> list[str]:
    allowed = [value for value in requested or ("confirmed", "tentative") if value != "cancelled"]
    if include_cancelled:
        allowed.append("cancelled")
    return list(dict.fromkeys(allowed)) or ["__none__"]


def export_ics(
    session: Session,
    *,
    identity: User,
    range_start: datetime,
    range_end: datetime,
    timezone: str,
    event_ids: Sequence[str] | None = None,
    include_cancelled: bool = False,
    filters: Mapping[str, Any] | None = None,
) -> bytes:
    try:
        ZoneInfo(timezone)
    except ZoneInfoNotFoundError:
        fail("validation_error", "Use a recognized IANA time zone.", 422)
    if range_start.tzinfo is None or range_end.tzinfo is None:
        fail("validation_error", "Export range bounds must include offsets.", 422)
    if range_start >= range_end or range_end - range_start > timedelta(days=62):
        fail("range_too_large", "Calendar export ranges may span at most 62 days.", 422)
    requested = list(event_ids or ())
    if len(requested) > MAX_EXPORT_ITEMS or len(requested) != len(set(requested)):
        fail("validation_error", "Export event IDs must be unique and limited to 500.", 422)
    filter_data = dict(filters or {})
    child_member = None
    requested_events: list[CalendarEvent] = []
    if identity.role == UserRole.CHILD:
        if not child_export_allowed(session, actor=identity):
            fail(
                "export_consent_required",
                "A managing parent must allow this child to export Calendar files.",
                403,
            )
        child_member = actor_member(session, identity)
        member_ids = filter_data.get("member_ids") or []
        if set(member_ids) - {child_member.id}:
            fail("forbidden", "Children may export only their own personal plans.", 403)
        scopes = filter_data.get("scopes") or []
        if set(scopes) - {"personal"}:
            fail("forbidden", "Children may export only their own personal plans.", 403)
        if filter_data.get("include_visible_to"):
            fail("forbidden", "Children may export only their own personal plans.", 403)
        layers = filter_data.get("layers") or ["events"]
        if set(layers) != {"events"} or filter_data.get("homeschool_only"):
            fail("forbidden", "Children may export only Calendar event plans.", 403)
        filter_data["scopes"] = ["personal"]
        filter_data["layers"] = ["events"]
        filter_data["include_visible_to"] = False
        filter_data["homeschool_only"] = False
        if event_ids is not None:
            for event_id in requested:
                event = get_event_for_household(
                    session,
                    household_id=identity.household_id,
                    event_id=event_id,
                    include_deleted=False,
                )
                require_event_view(session, event=event, actor=identity)
                if (
                    event.scope != "personal"
                    or event.created_by_member_id != child_member.id
                ):
                    fail(
                        "forbidden",
                        "Children may export only their own personal plans.",
                        403,
                    )
                requested_events.append(event)
    statuses = _status_filter(filter_data.pop("statuses", None), include_cancelled)
    if "deleted" in statuses:
        fail("validation_error", "Deleted events cannot be exported.", 422)
    page = read_authorized_range(
        session,
        identity=identity,
        range_start=range_start,
        range_end=range_end,
        person_ids=filter_data.pop("member_ids", None),
        member_match=filter_data.pop("member_match", "any"),
        include_visible_to=filter_data.pop("include_visible_to", False),
        scopes=filter_data.pop("scopes", None),
        tags=filter_data.pop("tags", None),
        statuses=statuses,
        busy_modes=filter_data.pop("busy_modes", None),
        layers=filter_data.pop("layers", ("events",)),
        conflict=filter_data.pop("conflict", None),
        location_query=filter_data.pop("location_query", None),
        homeschool_only=filter_data.pop("homeschool_only", False),
        limit=MAX_EXPORT_ITEMS,
    )
    filter_data.pop("show_completed_chores", None)
    if filter_data:
        fail("validation_error", "Unsupported export filter.", 422)
    if page.get("next_cursor") is not None:
        fail("page_incomplete", "Narrow the export range or filters to at most 500 occurrences.", 422)
    occurrence_ids = {row["event_id"] for row in page.get("occurrences", [])}
    selected_ids = set(requested) if event_ids is not None else occurrence_ids
    if event_ids is not None:
        if identity.role != UserRole.CHILD:
            for event_id in requested:
                event = get_event_for_household(
                    session,
                    household_id=identity.household_id,
                    event_id=event_id,
                    include_deleted=False,
                )
                require_event_view(session, event=event, actor=identity)
                requested_events.append(event)
        selected_ids.intersection_update(occurrence_ids)
    events = [
        get_event_for_household(
            session,
            household_id=identity.household_id,
            event_id=event_id,
            include_deleted=False,
        )
        for event_id in sorted(selected_ids)
    ]
    calendar = Calendar()
    calendar.add("prodid", "-//Family Manager//Family Calendar//EN")
    calendar.add("version", "2.0")
    calendar.add("calscale", "GREGORIAN")
    calendar.add("x-wr-timezone", timezone)
    if identity.role == UserRole.CHILD:
        assert child_member is not None
        by_id = {event.id: event for event in events}
        for occurrence in page.get("occurrences", []):
            event = by_id.get(occurrence["event_id"])
            if event is None:
                continue
            if (
                event.scope != "personal"
                or event.created_by_member_id != child_member.id
                or occurrence["scope"] != "personal"
            ):
                fail(
                    "forbidden",
                    "Children may export only their own personal plans.",
                    403,
                )
            calendar.add_component(_child_occurrence_component(event, occurrence))
        return calendar.to_ical()
    for event in events:
        require_event_view(session, event=event, actor=identity)
        uid = _event_uid(event)
        component = _base_component(event, uid)
        _add_recurrence(component, event)
        calendar.add_component(component)
        for exception in _exception_components(
            session, event=event, identity=identity, uid=uid
        ):
            calendar.add_component(exception)
    return calendar.to_ical()
