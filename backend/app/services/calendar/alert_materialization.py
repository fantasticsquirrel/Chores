"""Rolling trigger-window refresh, including bounded recurrence expansion."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from types import SimpleNamespace

from sqlalchemy import or_, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarRecurrenceException
from app.models.calendar_alerts import CalendarAlertRefreshState
from app.models.identity import User
from app.services.calendar.alerts import (
    MATERIALIZATION_CATCHUP,
    materialize_event_triggers,
    reminder_event_users,
)
from app.services.calendar.alert_recipients import event_reminder_users
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.reminder_rules import effective_reminder_rules, reminder_due_at
from app.services.calendar.alert_roots import live_alert_root_predicate
from app.services.calendar.schedule import ScheduleError, expand_occurrences


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _db_time(value: datetime) -> datetime:
    return _aware(value).replace(tzinfo=None)


def _fair_rows(session: Session, *, stream: str, model: type, conditions: tuple, limit: int) -> list:
    """Return a persisted round-robin batch ordered by a stable primary key."""
    # The write-first upsert serializes overlapping SQLite due passes before either
    # reads a cursor or claims a trigger, avoiding stale-snapshot upgrades.
    session.execute(sqlite_insert(CalendarAlertRefreshState).values(
        stream=stream,
        cursor=None,
        updated_at=datetime.now(UTC),
    ).on_conflict_do_nothing(index_elements=["stream"]))
    session.flush()
    state = session.get(CalendarAlertRefreshState, stream)
    if state is None:
        raise RuntimeError("Calendar alert refresh state could not be initialized.")
    cursor = int(state.cursor) if state.cursor is not None and model is User else state.cursor
    key = model.id
    query = select(model).where(*conditions)
    if cursor is not None:
        query = query.where(key > cursor)
    rows = list(session.scalars(query.order_by(key).limit(limit)).all())
    if not rows and cursor is not None:
        rows = list(session.scalars(
            select(model).where(*conditions).order_by(key).limit(limit)
        ).all())
    if rows:
        state.cursor = str(rows[-1].id)
        state.updated_at = datetime.now(UTC)
        session.flush()
    return rows


def fair_digest_users(session: Session, *, limit: int) -> list[User]:
    return _fair_rows(
        session,
        stream="digest_users",
        model=User,
        conditions=(User.active.is_(True),),
        limit=limit,
    )


def _candidate_start_windows(
    session: Session,
    *,
    event: CalendarEvent,
    users: list[User],
    delivery_start: datetime,
    delivery_end: datetime,
) -> list[tuple[datetime, datetime]]:
    """Resolve recipient rules once, before scanning recurrence occurrences."""
    windows: list[tuple[datetime, datetime]] = []
    event_start = _aware(event.start_utc)
    for user in users:
        preference = get_or_create_preferences(session, user=user)
        rules = effective_reminder_rules(
            session, event=event, user=user, preference=preference
        )
        if any(rule.get("kind") == "none" for rule in rules):
            continue
        for rule in rules[:5]:
            kind = rule.get("kind")
            if kind == "local_time":
                windows.append(
                    (delivery_start - timedelta(days=2), delivery_end + timedelta(days=2))
                )
                continue
            due = reminder_due_at(
                session,
                event=event,
                user=user,
                rule=rule,
                occurrence_start=event_start,
            )
            if due is None:
                continue
            lead = event_start - _aware(due)
            windows.append((delivery_start + lead, delivery_end + lead))
    return windows


def _in_start_windows(
    occurrence_start: datetime, windows: list[tuple[datetime, datetime]]
) -> bool:
    value = _aware(occurrence_start)
    return any(start <= value <= end for start, end in windows)


def refresh_due_window_no_commit(
    session: Session,
    *,
    now: datetime | None = None,
    limit: int = 500,
) -> int:
    """Materialize by delivery time, including event starts with long leads."""
    if limit < 1 or limit > 500:
        raise ValueError("Calendar alert refresh limit must be between 1 and 500.")
    current = _aware(now or datetime.now(UTC))
    earliest = _db_time(current)
    latest_start = _db_time(current + timedelta(days=410))
    events = _fair_rows(
        session,
        stream="events",
        model=CalendarEvent,
        conditions=(
            live_alert_root_predicate(),
            or_(CalendarEvent.end_utc > earliest, CalendarEvent.recurrence_json.is_not(None)),
            CalendarEvent.start_utc <= latest_start,
        ),
        limit=limit,
    )
    created = 0
    for event in events:
        users = reminder_event_users(session, event)
        if not event.recurrence_json:
            created += materialize_event_triggers(session, event, users, None, now=current)
            continue
        delivery_start = current - MATERIALIZATION_CATCHUP
        delivery_end = current + timedelta(days=45)
        base_windows = _candidate_start_windows(
            session,
            event=event,
            users=users,
            delivery_start=delivery_start,
            delivery_end=delivery_end,
        )
        exceptions = []
        override_by_key: dict[str, CalendarEvent] = {}
        for row in session.scalars(select(CalendarRecurrenceException).where(
            CalendarRecurrenceException.event_id == event.id,
            CalendarRecurrenceException.household_id == event.household_id,
        )).all():
            override = (
                session.get(CalendarEvent, row.override_event_id)
                if row.action == "override" and row.override_event_id
                else None
            )
            if override is not None:
                override_by_key[row.original_occurrence_key] = override
            exceptions.append(SimpleNamespace(
                original_occurrence_key=row.original_occurrence_key,
                action=row.action,
                override_event=(SimpleNamespace(starts_at=_aware(override.start_utc)) if override else None),
            ))
        adapter = SimpleNamespace(
            id=event.id,
            starts_at=_aware(event.start_utc),
            ends_at=_aware(event.end_utc),
            timezone=event.timezone,
            recurrence_timezone=event.timezone,
            recurrence_rule=json.loads(event.recurrence_json),
            all_day=event.all_day,
        )
        try:
            occurrences = expand_occurrences(
                event=adapter,
                range_start=_aware(current),
                range_end=_aware(current + timedelta(days=410)),
                exceptions=exceptions,
            )
        except (ScheduleError, ValueError, TypeError, json.JSONDecodeError):
            continue
        override_policy: dict[str, tuple[list[User], list[tuple[datetime, datetime]]]] = {}
        for occurrence in occurrences:
            occurrence_key = occurrence.original_start_local.isoformat(timespec="minutes")
            occurrence_override = override_by_key.get(occurrence_key)
            if occurrence_override is None:
                if not _in_start_windows(occurrence.start_utc, base_windows):
                    continue
                occurrence_users = event_reminder_users(
                    session,
                    root_event=event,
                    original_occurrence_key=occurrence_key,
                )
            else:
                policy = override_policy.get(occurrence_override.id)
                if policy is None:
                    override_users = event_reminder_users(
                        session,
                        root_event=event,
                        effective_event=occurrence_override,
                        original_occurrence_key=occurrence_key,
                    )
                    policy = (
                        override_users,
                        _candidate_start_windows(
                            session,
                            event=occurrence_override,
                            users=override_users,
                            delivery_start=delivery_start,
                            delivery_end=delivery_end,
                        ),
                    )
                    override_policy[occurrence_override.id] = policy
                occurrence_users, occurrence_windows = policy
                if not _in_start_windows(occurrence.start_utc, occurrence_windows):
                    continue
            created += materialize_event_triggers(
                session,
                event,
                occurrence_users,
                occurrence_key,
                occurrence_start=occurrence.start_utc,
                occurrence_end=(
                    occurrence_override.end_utc
                    if occurrence_override is not None
                    else occurrence.end_utc
                ),
                rule_event=occurrence_override,
                now=current,
                max_created=limit - created,
            )
            if created >= limit:
                return created
    return created


__all__ = ["fair_digest_users", "refresh_due_window_no_commit"]
