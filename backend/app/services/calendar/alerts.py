"""Transactional Calendar alert hooks used by core and requests."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import json
from typing import Any, Mapping, Sequence

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar import (
    CalendarEvent,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarMember,
)
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.calendar_requests import CalendarRequest
from app.models.identity import User
from app.models.notifications import Notification
from app.services.calendar.access import can_view_event
from app.services.calendar.alert_authorization import active_calendar_user, suppress_calendar_delivery_attempts
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.alert_promotion import reconcile_promoted_occurrence_alerts
from app.services.calendar.alert_recipients import (
    event_reminder_users,
    is_event_reminder_recipient,
)
from app.services.calendar.alert_trigger_identity import (
    calendar_event_occurrence_identity,
    calendar_event_rule_logical_key,
    find_calendar_event_rule_trigger,
    reconcile_calendar_trigger_occurrence_marker,
)
from app.services.calendar.reminder_rules import (
    effective_reminder_rules,
    effective_rule_channels,
    reminder_due_at,
)
from app.services.notification_creation import create_notification

MODULE_CALENDAR = "calendar"
MATERIALIZATION_CATCHUP = timedelta(minutes=5)
EVENT_CHANGE_KINDS = {"created", "updated", "cancelled", "deleted", "restored", "split", "access_changed", "occurrence_promoted"}
REQUEST_OUTCOMES = {"created", "updated", "revised", "withdrawn", "approved", "declined", "changes_requested", "expired"}


@dataclass(frozen=True)
class CalendarChange:
    kind: str
    original_occurrence_key: str | None = None
    removed_person_ids: tuple[str, ...] = ()
    affected_dates: tuple[str, ...] = ()


@dataclass(frozen=True)
class AlertChangeResult:
    notifications_created: int = 0
    triggers_created: int = 0
    rows_invalidated: int = 0


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _db_time(value: datetime) -> datetime:
    return _aware(value).replace(tzinfo=None)


def _actor_user(actor: Any) -> User:
    if isinstance(actor, User):
        return actor
    value = getattr(actor, "user", None)
    if isinstance(value, User):
        return value
    raise ValueError("Calendar alert actor is invalid.")


def _change_value(change: CalendarChange | Mapping[str, object] | Any, name: str, default: Any = None) -> Any:
    return change.get(name, default) if isinstance(change, Mapping) else getattr(change, name, default)


def reminder_event_users(session: Session, event: CalendarEvent) -> list[User]:
    return event_reminder_users(session, root_event=event)


def _person_users(session: Session, household_id: int, member_ids: Sequence[str]) -> list[User]:
    if not member_ids:
        return []
    members = session.scalars(select(CalendarMember).where(
        CalendarMember.household_id == household_id,
        CalendarMember.id.in_(set(member_ids)),
    )).all()
    user_ids = {member.user_id for member in members if member.user_id is not None}
    child_ids = {member.child_id for member in members if member.child_id is not None}
    if not user_ids and not child_ids:
        return []
    users = session.scalars(select(User).where(
        User.household_id == household_id,
        User.active.is_(True),
        or_(User.id.in_(user_ids or {-1}), User.child_id.in_(child_ids or {-1})),
    )).all()
    return [user for user in users if active_calendar_user(session, user, household_id)]


def _add_link(
    session: Session,
    notification: Notification,
    *,
    target_kind: str,
    event_id: str | None = None,
    request_id: str | None = None,
    original_occurrence_key: str | None = None,
) -> None:
    session.add(CalendarNotificationLink(
        notification_id=notification.id,
        household_id=notification.household_id,
        user_id=notification.user_id,
        target_kind=target_kind,
        event_id=event_id,
        request_id=request_id,
        original_occurrence_key=original_occurrence_key,
    ))
    session.flush()


def _notify(
    session: Session,
    *,
    user: User,
    category: str,
    title: str,
    body: str,
    dedup_key: str,
    target_kind: str,
    event_id: str | None = None,
    request_id: str | None = None,
    occurrence_key: str | None = None,
    expires_at: datetime | None = None,
) -> int:
    notification = create_notification(
        session,
        household_id=user.household_id,
        user_id=user.id,
        module_key=MODULE_CALENDAR,
        category=category,
        title=title,
        body=body,
        link_url="",
        dedup_key=dedup_key,
        expires_at=expires_at,
    )
    if notification is None:
        return 0
    _add_link(
        session,
        notification,
        target_kind=target_kind,
        event_id=event_id,
        request_id=request_id,
        original_occurrence_key=occurrence_key,
    )
    return 1


def materialize_event_triggers(
    session: Session,
    event: CalendarEvent,
    users: Sequence[User],
    occurrence_key: str | None,
    *,
    occurrence_start: datetime | None = None,
    occurrence_end: datetime | None = None,
    rule_event: CalendarEvent | None = None,
    now: datetime | None = None,
    max_created: int | None = None,
) -> int:
    current = _aware(now or datetime.now(UTC))
    horizon = current + timedelta(days=45)
    created = 0
    policy_event = rule_event or event
    for user in users:
        if max_created is not None and created >= max_created:
            break
        if not is_event_reminder_recipient(
            session,
            root_event=event,
            effective_event=policy_event,
            original_occurrence_key=occurrence_key,
            user=user,
        ):
            continue
        preference = get_or_create_preferences(session, user=user)
        if not preference.upcoming:
            continue
        rules = effective_reminder_rules(
            session, event=policy_event, user=user, preference=preference
        )
        if any(rule.get("kind") == "none" for rule in rules):
            continue
        for index, rule in enumerate(rules[:5]):
            if max_created is not None and created >= max_created:
                break
            due = reminder_due_at(
                session,
                event=policy_event,
                user=user,
                rule=rule,
                occurrence_start=occurrence_start,
            )
            if due is None or due > horizon:
                continue
            established_at = max(
                _aware(event.created_at),
                _aware(preference.updated_at),
                current,
            ) - MATERIALIZATION_CATCHUP
            if due < established_at:
                continue
            start = _aware(occurrence_start or event.start_utc)
            end = _aware(occurrence_end or event.end_utc)
            expiry = max(end, start + timedelta(hours=2))
            if expiry <= current:
                continue
            channels = effective_rule_channels(
                session, user=user, preference=preference, rule=rule
            )
            if not channels:
                continue
            occurrence_identity = calendar_event_occurrence_identity(
                event, occurrence_key
            )
            first_series_occurrence = bool(
                event.recurrence_json is not None
                and occurrence_identity is not None
                and occurrence_start is not None
                and _aware(occurrence_start) == _aware(event.start_utc)
            )
            logical_key = calendar_event_rule_logical_key(
                event_id=event.id,
                occurrence_key=occurrence_identity,
                event_start_local=event.start_local,
                user_id=user.id,
                event_version=event.version,
                rule_revision=preference.version,
                rule_index=index,
            )
            existing = find_calendar_event_rule_trigger(
                session,
                event=event,
                user=user,
                occurrence_identity=occurrence_identity,
                first_series_occurrence=first_series_occurrence,
                rule_revision=preference.version,
                rule_index=index,
            )
            if existing is not None:
                reconcile_calendar_trigger_occurrence_marker(
                    existing,
                    event=event,
                    occurrence_identity=occurrence_identity,
                    requested_occurrence_key=occurrence_key,
                    first_series_occurrence=first_series_occurrence,
                )
                existing.event_version = event.version
                continue
            session.add(CalendarReminderTrigger(
                household_id=event.household_id,
                user_id=user.id,
                event_id=event.id,
                original_occurrence_key=(
                    occurrence_identity
                    if occurrence_key is not None and event.recurrence_json is None
                    else occurrence_key
                ),
                kind="upcoming",
                channels_json=json.dumps(channels, separators=(",", ":")),
                logical_key=logical_key,
                due_at=_db_time(due),
                expires_at=_db_time(expiry),
                event_version=event.version,
                rule_revision=preference.version,
            ))
            created += 1
    session.flush()
    return created


def invalidate_calendar_alerts(
    session: Session,
    *,
    household_id: int,
    event_id: str | None = None,
    request_id: str | None = None,
    user_ids: Sequence[int] | None = None,
    reason: str,
) -> int:
    if not reason or len(reason) > 64 or (event_id is None and request_id is None and not user_ids):
        raise ValueError("A bounded Calendar alert invalidation target and reason are required.")
    now = _db_time(datetime.now(UTC))
    trigger_query = select(CalendarReminderTrigger).where(CalendarReminderTrigger.household_id == household_id)
    link_query = select(CalendarNotificationLink).where(CalendarNotificationLink.household_id == household_id)
    if event_id is not None:
        trigger_query = trigger_query.where(CalendarReminderTrigger.event_id == event_id)
        link_query = link_query.where(CalendarNotificationLink.event_id == event_id)
    if request_id is not None:
        trigger_query = trigger_query.where(CalendarReminderTrigger.request_id == request_id)
        link_query = link_query.where(CalendarNotificationLink.request_id == request_id)
    if user_ids:
        trigger_query = trigger_query.where(CalendarReminderTrigger.user_id.in_(set(user_ids)))
        link_query = link_query.where(CalendarNotificationLink.user_id.in_(set(user_ids)))
    count = 0
    notification_ids: list[int] = []
    for row in session.scalars(trigger_query).all():
        if row.state in {"scheduled", "processing"}:
            row.state, row.invalidated_at, row.invalidation_reason, row.lease_expires_at = "invalidated", now, reason, None
            count += 1
    for row in session.scalars(link_query).all():
        if row.invalidated_at is None and row.target_kind != "generic_removal":
            row.invalidated_at, row.invalidation_reason = now, reason
            notification_ids.append(row.notification_id)
            count += 1
    suppress_calendar_delivery_attempts(session, notification_ids=notification_ids)
    session.flush()
    return count


def record_event_change(
    session: Session,
    *,
    household_id: int,
    actor: Any,
    event: CalendarEvent,
    change: CalendarChange | Mapping[str, object] | Any,
) -> AlertChangeResult:
    user = _actor_user(actor)
    kind = str(_change_value(change, "kind", _change_value(change, "action", ""))).lower()
    if event.household_id != household_id or user.household_id != household_id or kind not in EVENT_CHANGE_KINDS:
        raise ValueError("Invalid Calendar event alert change.")
    occurrence_key = _change_value(change, "original_occurrence_key")
    if kind == "occurrence_promoted":
        invalidated = reconcile_promoted_occurrence_alerts(
            session, event=event, original_occurrence_key=occurrence_key
        )
        return AlertChangeResult(rows_invalidated=invalidated)
    removed = tuple(_change_value(change, "removed_person_ids", ()) or ())
    invalidated = invalidate_calendar_alerts(session, household_id=household_id, event_id=event.id, reason=f"event_{kind}")
    recipients = event_reminder_users(session, root_event=event)
    removed_users = _person_users(session, household_id, removed)
    removed_user_ids = {removed_user.id for removed_user in removed_users}
    notifications = 0
    if kind == "created":
        for recipient in recipients:
            preference = get_or_create_preferences(session, user=recipient)
            if recipient.id == user.id or not preference.invitations:
                continue
            notifications += _notify(
                session,
                user=recipient,
                category="calendar_invitation",
                title="Calendar invitation",
                body="You were added to a calendar item.",
                dedup_key=f"calendar:event:{event.id}:v{event.version}:invitation:{recipient.id}",
                target_kind="calendar_event",
                event_id=event.id,
                occurrence_key=occurrence_key,
                expires_at=_aware(event.end_utc) + timedelta(days=1),
            )
    else:
        preference_flag = "cancellations" if kind in {"cancelled", "deleted"} else "changes"
        for recipient in recipients:
            preference = get_or_create_preferences(session, user=recipient)
            if (
                recipient.id == user.id
                or recipient.id in removed_user_ids
                or not getattr(preference, preference_flag)
            ):
                continue
            cancellation = kind in {"cancelled", "deleted"}
            notifications += _notify(
                session,
                user=recipient,
                category="calendar_cancellation" if cancellation else "calendar_change",
                title="Calendar cancelled" if cancellation else "Calendar updated",
                body="A calendar item was cancelled." if cancellation else "A calendar item you follow changed.",
                dedup_key=f"calendar:event:{event.id}:v{event.version}:{kind}:{recipient.id}",
                target_kind="calendar_home" if cancellation else "calendar_event",
                event_id=event.id,
                occurrence_key=occurrence_key,
                expires_at=_aware(event.end_utc) + timedelta(days=1),
            )
    for removed_user in removed_users:
        if removed_user.id == user.id:
            continue
        try:
            if can_view_event(session, event=event, actor=removed_user):
                continue
        except (LookupError, TypeError, ValueError):
            pass
        existing_removal = session.scalar(
            select(CalendarNotificationLink.notification_id).where(
                CalendarNotificationLink.household_id == household_id,
                CalendarNotificationLink.user_id == removed_user.id,
                CalendarNotificationLink.target_kind == "generic_removal",
                CalendarNotificationLink.event_id == event.id,
                CalendarNotificationLink.invalidated_at.is_(None),
            )
        )
        if existing_removal is not None:
            continue
        notifications += _notify(
            session, user=removed_user, category="calendar_removal",
            title="Calendar access changed", body="A calendar item is no longer shared with you.",
            dedup_key=f"calendar:removed:{event.id}:v{event.version}:{removed_user.id}",
            target_kind="generic_removal", event_id=event.id,
            expires_at=datetime.now(UTC) + timedelta(days=30),
        )
    trigger_users = reminder_event_users(session, event)
    triggers = 0 if kind in {"cancelled", "deleted"} else materialize_event_triggers(session, event, trigger_users, occurrence_key)
    return AlertChangeResult(notifications, triggers, invalidated)


def record_rsvp_change(
    session: Session,
    *,
    household_id: int,
    actor: Any,
    event: CalendarEvent,
    participant: CalendarEventParticipant,
    previous_response: str,
) -> AlertChangeResult:
    if participant.event_id != event.id or participant.household_id != household_id or not previous_response:
        raise ValueError("Invalid RSVP alert change.")
    occurrence_key = session.scalar(
        select(CalendarEventOccurrenceResponse.original_occurrence_key)
        .where(
            CalendarEventOccurrenceResponse.event_id == event.id,
            CalendarEventOccurrenceResponse.member_id == participant.member_id,
            CalendarEventOccurrenceResponse.household_id == household_id,
            CalendarEventOccurrenceResponse.updated_at == event.updated_at,
        )
        .order_by(CalendarEventOccurrenceResponse.original_occurrence_key)
        .limit(1)
    )
    return record_event_change(
        session, household_id=household_id, actor=actor, event=event,
        change=CalendarChange(kind="updated", original_occurrence_key=occurrence_key),
    )


def record_request_outcome(
    session: Session,
    *,
    household_id: int,
    actor: Any,
    request: CalendarRequest,
    outcome: str,
    published_event: CalendarEvent | None = None,
) -> AlertChangeResult:
    user = _actor_user(actor)
    outcome = outcome.lower()
    if request.household_id != household_id or user.household_id != household_id or outcome not in REQUEST_OUTCOMES:
        raise ValueError("Invalid Calendar request alert outcome.")
    invalidated = invalidate_calendar_alerts(session, household_id=household_id, request_id=request.id, reason=f"request_{outcome}")
    candidates = session.scalars(select(User).where(User.household_id == household_id, User.active.is_(True))).all()
    recipients = [candidate for candidate in candidates if active_calendar_user(session, candidate, household_id) and (
        candidate.id == request.requester_user_id or candidate.role.value in {"PARENT", "PARENT_ADMIN"}
    )]
    created = 0
    for recipient in recipients:
        if recipient.id == user.id:
            continue
        preference = get_or_create_preferences(session, user=recipient)
        if not preference.request_decisions:
            continue
        target_event_id = published_event.id if outcome == "approved" and published_event is not None else None
        created += _notify(
            session, user=recipient, category="calendar_request",
            title="Calendar request updated", body="A calendar request has a new outcome.",
            dedup_key=f"calendar:request:{request.id}:v{request.version}:{outcome}:{recipient.id}",
            target_kind="calendar_event" if target_event_id else "calendar_request",
            event_id=target_event_id, request_id=None if target_event_id else request.id,
            occurrence_key=None if target_event_id else request.original_occurrence_key,
            expires_at=_aware(request.expires_at) + timedelta(days=30),
        )
    return AlertChangeResult(created, 0, invalidated)


record_request_change = record_request_outcome


__all__ = [
    "AlertChangeResult", "CalendarChange", "MATERIALIZATION_CATCHUP", "invalidate_calendar_alerts",
    "record_event_change", "record_request_change", "record_request_outcome", "record_rsvp_change",
    "materialize_event_triggers", "reminder_event_users",
]
