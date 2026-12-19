"""Fail-closed validation for one-time reviewed iCalendar commits."""

from __future__ import annotations

from typing import Any, Mapping, Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.identity import User
from app.schemas.calendar_ics import IcsCommitSelection
from app.services.calendar.access import fail, require_event_manage


def validated_commit_items(
    session: Session,
    *,
    identity: User,
    stored: Mapping[str, Any],
    selections: Sequence[IcsCommitSelection],
) -> list[tuple[IcsCommitSelection, Mapping[str, Any], CalendarEvent | None]]:
    by_id = {item["id"]: item for item in stored["items"]}
    if any(selection.item_id not in by_id for selection in selections):
        fail("validation_error", "A selected import item is not in this preview.", 422)
    checked: list[
        tuple[IcsCommitSelection, Mapping[str, Any], CalendarEvent | None]
    ] = []
    for selection in selections:
        item = by_id[selection.item_id]
        if selection.action == "skip":
            checked.append((selection, item, None))
            continue
        if selection.action != item.get("action"):
            fail(
                "validation_error",
                "The import action must match the reviewed preview item.",
                422,
            )
        unknown_tzid = item.get("unknown_tzid")
        if unknown_tzid and selection.timezone is None:
            fail("validation_error", "Choose a time zone for every unknown TZID.", 422)
        if not unknown_tzid and selection.timezone is not None:
            fail(
                "validation_error",
                "A time-zone choice is only valid for an unknown TZID.",
                422,
            )
        duplicate = session.scalar(
            select(CalendarEvent).where(
                CalendarEvent.id == item.get("duplicate_event_id", ""),
                CalendarEvent.household_id == identity.household_id,
                CalendarEvent.source_uid == item["source_uid"],
                CalendarEvent.deleted_at.is_(None),
            )
        )
        if selection.action == "create":
            appeared = session.scalar(
                select(CalendarEvent.id).where(
                    CalendarEvent.household_id == identity.household_id,
                    CalendarEvent.source_uid == item["source_uid"],
                    CalendarEvent.deleted_at.is_(None),
                )
            )
            if appeared is not None:
                fail(
                    "stale_version",
                    "A matching event appeared after this import preview.",
                    409,
                )
            checked.append((selection, item, None))
            continue
        if duplicate is None:
            fail(
                "stale_version",
                "The reviewed event changed after this import preview.",
                409,
            )
        require_event_manage(session, event=duplicate, actor=identity)
        if duplicate.version != item.get("duplicate_event_version"):
            fail(
                "stale_version",
                "The reviewed event changed after this import preview.",
                409,
                current_version=duplicate.version,
            )
        checked.append((selection, item, duplicate))
    return checked
