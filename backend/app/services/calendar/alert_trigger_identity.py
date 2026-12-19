"""Canonical identity lookup for Calendar event-rule reminder triggers."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.calendar_alerts import CalendarReminderTrigger
from app.models.identity import User
from app.services.calendar.recurrence_lifecycle import (
    canonical_single_occurrence_key,
)


def calendar_event_rule_logical_key(
    *,
    event_id: str,
    occurrence_key: str | None,
    event_start_local: str,
    user_id: int,
    event_version: int,
    rule_revision: int,
    rule_index: int,
) -> str:
    """Return the canonical persisted identity for one event reminder rule."""
    occurrence_identity = occurrence_key or _local_minute_key(event_start_local)
    return (
        f"calendar:{event_id}:{occurrence_identity}:{user_id}:v{event_version}:"
        f"r{rule_revision}:{rule_index}"
    )


def _local_minute_key(value: str) -> str:
    return datetime.fromisoformat(value).isoformat(timespec="minutes")


def calendar_event_occurrence_identity(
    event: CalendarEvent,
    occurrence_key: str | None,
) -> str:
    """Return one stable logical identity without changing a stored marker."""
    if event.recurrence_json is None:
        return canonical_single_occurrence_key(
            event, occurrence_key or event.start_local
        )
    if occurrence_key is not None:
        return occurrence_key
    return _local_minute_key(event.start_local)


def _marker_aliases(
    event: CalendarEvent,
    occurrence_identity: str,
    *,
    first_series_occurrence: bool,
) -> tuple[str | None, ...]:
    if event.recurrence_json is None:
        aliases: list[str | None] = [None, occurrence_identity]
        if event.all_day:
            aliases.append(occurrence_identity[:10])
        return tuple(aliases)
    if first_series_occurrence:
        return (None, occurrence_identity)
    return (occurrence_identity,)


def _logical_identity_aliases(
    event: CalendarEvent,
    occurrence_identity: str,
) -> tuple[str, ...]:
    aliases = [occurrence_identity]
    if event.recurrence_json is None and event.all_day:
        aliases.append(occurrence_identity[:10])
    return tuple(aliases)


def calendar_occurrence_trigger_clause(
    occurrence_identity: str | None,
    *,
    first_series_occurrence: bool,
) -> Any:
    """Match an occurrence, retaining the legacy null marker for series roots."""
    if first_series_occurrence:
        return or_(
            CalendarReminderTrigger.original_occurrence_key == occurrence_identity,
            CalendarReminderTrigger.original_occurrence_key.is_(None),
        )
    if occurrence_identity is not None:
        return CalendarReminderTrigger.original_occurrence_key == occurrence_identity
    return CalendarReminderTrigger.original_occurrence_key.is_(None)


def reconcile_calendar_trigger_occurrence_marker(
    trigger: CalendarReminderTrigger,
    *,
    event: CalendarEvent,
    occurrence_identity: str,
    requested_occurrence_key: str | None,
    first_series_occurrence: bool,
) -> None:
    """Canonicalize a mutable active marker, never a delivered history row."""
    if trigger.state not in {"scheduled", "processing"}:
        return
    if event.recurrence_json is None:
        if requested_occurrence_key is not None or trigger.original_occurrence_key:
            trigger.original_occurrence_key = occurrence_identity
        return
    if first_series_occurrence and trigger.original_occurrence_key is None:
        trigger.original_occurrence_key = occurrence_identity


def find_calendar_event_rule_trigger(
    session: Session,
    *,
    event: CalendarEvent,
    user: User,
    occurrence_identity: str | None,
    first_series_occurrence: bool,
    rule_revision: int,
    rule_index: int,
) -> CalendarReminderTrigger | None:
    """Find only the canonical row for an exact occurrence rule identity.

    A promoted series may have an authorized row whose event-version column was
    advanced while its immutable logical key still names an older event version.
    Already queued or dismissed rows may likewise retain an older version. These
    cases remain exact matches for event, user, occurrence, preference revision,
    and rule index; mutable scheduled/processing rows require the current version.
    """
    canonical_identity = calendar_event_occurrence_identity(
        event, occurrence_identity
    )
    logical_identities = _logical_identity_aliases(event, canonical_identity)
    prefixes = tuple(
        f"calendar:{event.id}:{identity}:{user.id}:v"
        for identity in logical_identities
    )
    suffix = f":r{rule_revision}:{rule_index}"
    current_keys = {
        f"{prefix}{event.version}{suffix}" for prefix in prefixes
    }
    marker_aliases = _marker_aliases(
        event,
        canonical_identity,
        first_series_occurrence=first_series_occurrence,
    )
    rows = session.scalars(
        select(CalendarReminderTrigger)
        .where(
            CalendarReminderTrigger.event_id == event.id,
            CalendarReminderTrigger.user_id == user.id,
            CalendarReminderTrigger.kind == "upcoming",
            CalendarReminderTrigger.rule_revision == rule_revision,
            or_(
                *(
                    CalendarReminderTrigger.original_occurrence_key == marker
                    if marker is not None
                    else CalendarReminderTrigger.original_occurrence_key.is_(None)
                    for marker in marker_aliases
                )
            ),
            or_(
                *(
                    CalendarReminderTrigger.logical_key.startswith(prefix)
                    for prefix in prefixes
                )
            ),
            CalendarReminderTrigger.logical_key.endswith(suffix),
        )
    ).all()
    matches: list[tuple[int, CalendarReminderTrigger]] = []
    for row in rows:
        prefix = next(
            (value for value in prefixes if row.logical_key.startswith(value)),
            None,
        )
        if prefix is None:
            continue
        version_text = row.logical_key[len(prefix) : -len(suffix)]
        if not version_text.isdigit():
            continue
        logical_version = int(version_text)
        if logical_version < 1 or logical_version > event.version:
            continue
        exact_current = row.logical_key in current_keys
        current_active = (
            row.state in {"scheduled", "processing"}
            and row.event_version == event.version
        )
        historical = row.state in {"queued", "dismissed"}
        if exact_current or current_active or historical:
            matches.append((logical_version, row))
    if not matches:
        return None
    matches.sort(
        key=lambda item: (
            item[1].logical_key not in current_keys,
            item[1].state == "dismissed",
            -item[0],
            item[1].id,
        )
    )
    return matches[0][1]


__all__ = [
    "calendar_event_rule_logical_key",
    "calendar_event_occurrence_identity",
    "calendar_occurrence_trigger_clause",
    "find_calendar_event_rule_trigger",
    "reconcile_calendar_trigger_occurrence_marker",
]
