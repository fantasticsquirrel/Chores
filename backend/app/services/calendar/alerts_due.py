"""Bounded one-shot Calendar due pass. No provider I/O occurs here."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
import hashlib
import json
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderMute, CalendarReminderTrigger
from app.models.calendar_requests import CalendarRequest
from app.models.identity import Household, User
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.services.calendar.alert_authorization import active_calendar_user, authorized_event_occurrence
from app.services.calendar.alert_recipients import is_event_reminder_recipient
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.notification_creation import create_notification
from app.services.notification_preferences import (
    get_user_notification_settings,
    notification_channel_enabled,
    quiet_hours_end,
)

MAX_DUE_BATCH = 500


def _db_time(value: datetime) -> datetime:
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value


def claim_due_trigger_ids(
    session: Session,
    *,
    trigger_ids: list[str],
    clock: datetime,
    lease_seconds: int,
) -> tuple[list[str], datetime]:
    """CAS-claim a previously selected batch; stale competing candidates lose."""
    eligible = or_(
        and_(CalendarReminderTrigger.state == "scheduled", CalendarReminderTrigger.due_at <= clock),
        and_(CalendarReminderTrigger.state == "processing", CalendarReminderTrigger.lease_expires_at <= clock),
    )
    claimed: list[str] = []
    lease = clock + timedelta(seconds=lease_seconds)
    for trigger_id in trigger_ids:
        result = session.execute(update(CalendarReminderTrigger).where(
            CalendarReminderTrigger.id == trigger_id,
            eligible,
        ).values(
            state="processing", lease_expires_at=lease
        ), execution_options={"synchronize_session": False})
        if result.rowcount == 1:
            claimed.append(trigger_id)
    session.flush()
    return claimed, lease


def _channels(raw: str) -> set[str]:
    try:
        value = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return set()
    if not isinstance(value, list):
        return set()
    return {item for item in value if item in {"in_app", "browser_push", "native_push"}}


def _effective_channels(session: Session, trigger: CalendarReminderTrigger, user: User, preference: object) -> tuple[set[str], dict]:
    settings = get_user_notification_settings(session, user.id)["calendar"]
    channels = {
        channel for channel in _channels(trigger.channels_json)
        if notification_channel_enabled(settings, channel)
    }
    if getattr(preference, "browser_push_state") != "enabled":
        channels.discard("browser_push")
    if getattr(preference, "native_push_state") != "enabled":
        channels.discard("native_push")
    return channels, settings


def _defer_quiet_push(
    session: Session,
    *,
    trigger: CalendarReminderTrigger,
    preference: object,
    settings: dict,
    channels: set[str],
    current: datetime,
) -> tuple[set[str], str | None]:
    pushes = channels & {"browser_push", "native_push"}
    if not pushes or not getattr(preference, "quiet_enabled"):
        return channels, None
    quiet_settings = settings | {
        "quiet_hours_enabled": True,
        "quiet_hours_start": getattr(preference, "quiet_start"),
        "quiet_hours_end": getattr(preference, "quiet_end"),
        "quiet_hours_timezone": getattr(preference, "quiet_timezone"),
    }
    resume = quiet_hours_end(current, getattr(preference, "quiet_timezone"), quiet_settings)
    if resume is None:
        return channels, None
    expires = trigger.expires_at.replace(tzinfo=UTC) if trigger.expires_at.tzinfo is None else trigger.expires_at.astimezone(UTC)
    remaining = channels - pushes
    if resume >= expires:
        return remaining, "quiet_push_expired"
    if not remaining:
        trigger.channels_json = json.dumps(sorted(pushes), separators=(",", ":"))
        trigger.due_at = _db_time(resume)
        trigger.snoozed_until = None
        trigger.state, trigger.lease_expires_at = "scheduled", None
        return set(), "deferred"
    digest = hashlib.sha256(f"{trigger.logical_key}:{resume.isoformat()}".encode()).hexdigest()[:24]
    logical_key = f"calendar:quiet:{trigger.id}:{digest}"
    if session.scalar(select(CalendarReminderTrigger.id).where(
        CalendarReminderTrigger.logical_key == logical_key
    )) is None:
        session.add(CalendarReminderTrigger(
            household_id=trigger.household_id,
            user_id=trigger.user_id,
            event_id=trigger.event_id,
            request_id=trigger.request_id,
            original_occurrence_key=trigger.original_occurrence_key,
            kind=trigger.kind,
            channels_json=json.dumps(sorted(pushes), separators=(",", ":")),
            logical_key=logical_key,
            due_at=_db_time(resume),
            expires_at=trigger.expires_at,
            event_version=trigger.event_version,
            rule_revision=trigger.rule_revision,
        ))
    return remaining, "deferred_push"


def _authorize_trigger(session: Session, trigger: CalendarReminderTrigger, now: datetime) -> tuple[User | None, object | None, str]:
    user = session.get(User, trigger.user_id)
    if not active_calendar_user(session, user, trigger.household_id):
        return None, None, "access_disabled"
    preference = get_or_create_preferences(session, user=user)
    if preference.version != trigger.rule_revision:
        return user, None, "rule_changed"
    if trigger.kind == "upcoming" and not preference.upcoming:
        return user, None, "category_disabled"
    if trigger.kind == "morning_digest" and not preference.morning_digest:
        return user, None, "category_disabled"
    if trigger.kind == "weekly_digest" and not preference.weekly_digest:
        return user, None, "category_disabled"
    if trigger.kind in {"morning_digest", "weekly_digest"} and not trigger.event_id and not trigger.request_id:
        return user, "calendar_home", "authorized"
    if trigger.event_id:
        root_event = session.get(CalendarEvent, trigger.event_id)
        event = authorized_event_occurrence(
            session,
            user=user,
            event_id=trigger.event_id,
            original_occurrence_key=trigger.original_occurrence_key,
        )
        if (
            event is None
            or root_event is None
            or root_event.version != trigger.event_version
            or not is_event_reminder_recipient(
                session,
                root_event=root_event,
                effective_event=event,
                original_occurrence_key=trigger.original_occurrence_key,
                user=user,
            )
        ):
            return user, None, "event_inaccessible"
        muted = session.scalar(select(CalendarReminderMute.id).where(
            CalendarReminderMute.user_id == user.id,
            CalendarReminderMute.event_id == trigger.event_id,
        ))
        if muted:
            return user, None, "series_muted"
        return user, event, "authorized"
    if trigger.request_id:
        request = session.get(CalendarRequest, trigger.request_id)
        if request is None or request.household_id != trigger.household_id or not (
            user.id == request.requester_user_id or user.role.value in {"PARENT", "PARENT_ADMIN"}
        ):
            return user, None, "request_inaccessible"
        return user, request, "authorized"
    return user, None, "target_missing"


def _process_claimed(session: Session, trigger: CalendarReminderTrigger, current: datetime) -> str:
    now_db = _db_time(current)
    if trigger.expires_at <= now_db:
        trigger.state, trigger.lease_expires_at = "expired", None
        trigger.invalidation_reason = "usefulness_expired"
        return "expired"
    if trigger.snoozed_until is not None and trigger.snoozed_until > now_db:
        trigger.state, trigger.due_at, trigger.lease_expires_at = "scheduled", trigger.snoozed_until, None
        return "snoozed"
    user, target, reason = _authorize_trigger(session, trigger, current)
    if user is None or target is None:
        trigger.state, trigger.invalidated_at, trigger.invalidation_reason, trigger.lease_expires_at = "invalidated", now_db, reason, None
        return "invalidated"
    preference = get_or_create_preferences(session, user=user)
    channels, settings = _effective_channels(session, trigger, user, preference)
    if not channels:
        trigger.state, trigger.invalidated_at, trigger.invalidation_reason, trigger.lease_expires_at = "invalidated", now_db, "channels_disabled", None
        return "invalidated"
    channels, quiet_outcome = _defer_quiet_push(
        session,
        trigger=trigger,
        preference=preference,
        settings=settings,
        channels=channels,
        current=current,
    )
    if quiet_outcome == "deferred":
        return "deferred"
    if not channels:
        trigger.state, trigger.invalidated_at, trigger.invalidation_reason, trigger.lease_expires_at = (
            "invalidated", now_db, quiet_outcome or "channels_disabled", None
        )
        return "expired" if quiet_outcome == "quiet_push_expired" else "invalidated"
    if isinstance(target, CalendarEvent):
        title, body = "Upcoming calendar item", f"{target.title} is coming up."
        target_kind, event_id, request_id = "calendar_event", trigger.event_id, None
    elif target == "calendar_home":
        title, body = "Calendar digest", "Your calendar digest is ready."
        target_kind, event_id, request_id = "calendar_home", None, None
    else:
        title, body = "Calendar request update", "A calendar request needs your attention."
        target_kind, event_id, request_id = "calendar_request", None, target.id
    notification = create_notification(
        session,
        household_id=trigger.household_id,
        user_id=trigger.user_id,
        module_key="calendar",
        category=trigger.kind,
        title=title,
        body=body,
        link_url="",
        dedup_key=f"calendar:trigger:{trigger.logical_key}:{trigger.due_at.isoformat()}",
        expires_at=trigger.expires_at,
        channels=channels,
    )
    if notification is None:
        trigger.state, trigger.invalidated_at, trigger.invalidation_reason, trigger.lease_expires_at = "invalidated", now_db, "channels_disabled", None
        return "invalidated"
    session.add(CalendarNotificationLink(
        notification_id=notification.id,
        household_id=trigger.household_id,
        user_id=trigger.user_id,
        target_kind=target_kind,
        event_id=event_id,
        request_id=request_id,
        original_occurrence_key=trigger.original_occurrence_key,
    ))
    trigger.notification_id, trigger.state, trigger.lease_expires_at = notification.id, "queued", None
    session.flush()
    return "queued"


def _materialize_digest_triggers(session: Session, *, now: datetime, limit: int) -> int:
    created = 0
    from app.services.calendar.alert_materialization import fair_digest_users

    users = fair_digest_users(session, limit=limit)
    for user in users:
        if not active_calendar_user(session, user, user.household_id):
            continue
        household = session.get(Household, user.household_id)
        if household is None:
            continue
        try:
            zone = ZoneInfo(household.timezone)
        except ZoneInfoNotFoundError:
            zone = ZoneInfo("UTC")
        local_now = now.astimezone(zone)
        preference = get_or_create_preferences(session, user=user)
        kinds = []
        if preference.morning_digest:
            kinds.append("morning_digest")
        if preference.weekly_digest and local_now.weekday() == 0:
            kinds.append("weekly_digest")
        for kind in kinds:
            due_local = datetime.combine(local_now.date(), time(7, 0), tzinfo=zone)
            due = due_local.astimezone(UTC)
            if not (due <= now < due + timedelta(hours=2)):
                continue
            logical_key = f"calendar:{kind}:{user.id}:{local_now.date().isoformat()}"
            existing = session.scalar(select(CalendarReminderTrigger).where(
                CalendarReminderTrigger.logical_key == logical_key
            ))
            if existing is not None:
                continue
            channels = ["in_app"]
            if preference.browser_push_state == "enabled":
                channels.append("browser_push")
            if preference.native_push_state == "enabled":
                channels.append("native_push")
            values = {
                "household_id": user.household_id,
                "user_id": user.id,
                "kind": kind,
                "channels_json": json.dumps(channels, separators=(",", ":")),
                "logical_key": logical_key,
                "due_at": _db_time(due),
                "expires_at": _db_time(due + timedelta(hours=2)),
                "rule_revision": preference.version,
                "state": "scheduled",
                "invalidated_at": None,
                "invalidation_reason": "",
            }
            session.add(CalendarReminderTrigger(**values))
            created += 1
    session.flush()
    return created


def calendar_due_diagnostics(
    session: Session,
    *,
    now: datetime,
    recovered_leases: int = 0,
) -> dict[str, int]:
    """Return redacted aggregate health metrics without provider error content."""
    clock = _db_time(now)
    eligible = or_(
        and_(
            CalendarReminderTrigger.state == "scheduled",
            CalendarReminderTrigger.due_at <= clock,
        ),
        and_(
            CalendarReminderTrigger.state == "processing",
            CalendarReminderTrigger.lease_expires_at <= clock,
        ),
    )
    oldest = session.scalar(
        select(func.min(CalendarReminderTrigger.due_at)).where(eligible)
    )
    oldest_due_seconds = 0
    if oldest is not None:
        oldest_due_seconds = max(0, int((clock - oldest).total_seconds()))
    attempt_counts = dict(
        session.execute(
            select(NotificationDeliveryAttempt.status, func.count())
            .join(
                Notification,
                Notification.id == NotificationDeliveryAttempt.notification_id,
            )
            .where(Notification.module_key == "calendar")
            .group_by(NotificationDeliveryAttempt.status)
        ).all()
    )
    expired = session.scalar(
        select(func.count())
        .select_from(CalendarReminderTrigger)
        .where(CalendarReminderTrigger.state == "expired")
    )
    return {
        "oldest_due_seconds": oldest_due_seconds,
        "retry_attempts": int(attempt_counts.get("retry", 0)),
        "recovered_leases": recovered_leases,
        "expired_triggers": int(expired or 0),
        "failed_attempts": int(attempt_counts.get("dead", 0)),
    }


def run_calendar_due_pass_in_session(
    session: Session,
    *,
    now: datetime | None = None,
    limit: int = 100,
    lease_seconds: int = 120,
    include_diagnostics: bool = False,
) -> dict[str, int]:
    if limit < 1 or lease_seconds < 30 or lease_seconds > 900:
        raise ValueError("Calendar due pass bounds are invalid.")
    current = now or datetime.now(UTC)
    current = current.astimezone(UTC) if current.tzinfo else current.replace(tzinfo=UTC)
    clock = _db_time(current)
    batch = min(limit, MAX_DUE_BATCH)
    from app.services.calendar.alert_materialization import refresh_due_window_no_commit

    materialized = refresh_due_window_no_commit(session, now=current, limit=batch)
    materialized += _materialize_digest_triggers(session, now=current, limit=batch)
    eligible = or_(
        and_(CalendarReminderTrigger.state == "scheduled", CalendarReminderTrigger.due_at <= clock),
        and_(CalendarReminderTrigger.state == "processing", CalendarReminderTrigger.lease_expires_at <= clock),
    )
    ids = list(session.scalars(select(CalendarReminderTrigger.id).where(eligible).order_by(
        CalendarReminderTrigger.due_at, CalendarReminderTrigger.id
    ).limit(batch)).all())
    recovered_leases = int(session.scalar(
        select(func.count())
        .select_from(CalendarReminderTrigger)
        .where(
            CalendarReminderTrigger.id.in_(ids or {""}),
            CalendarReminderTrigger.state == "processing",
            CalendarReminderTrigger.lease_expires_at <= clock,
        )
    ) or 0)
    claimed, lease = claim_due_trigger_ids(
        session,
        trigger_ids=ids,
        clock=clock,
        lease_seconds=lease_seconds,
    )
    counts: dict[str, int] = {}
    if materialized:
        counts["materialized"] = materialized
    if claimed:
        counts["claimed"] = len(claimed)
    for trigger_id in claimed:
        session.expire_all()
        trigger = session.get(CalendarReminderTrigger, trigger_id)
        if trigger is None or trigger.state != "processing" or trigger.lease_expires_at != lease:
            continue
        outcome = _process_claimed(session, trigger, current)
        session.flush()
        counts[outcome] = counts.get(outcome, 0) + 1
    # Conflict discovery owns an independent cursor/budget. A reminder backlog
    # therefore neither starves the daily sweep nor gets consumed by it.
    from app.services.calendar.conflict_scan import (
        run_daily_conflict_scan_in_session,
    )

    conflict_counts = run_daily_conflict_scan_in_session(
        session, now=current, limit=batch
    )
    for key, value in conflict_counts.items():
        counts[key] = counts.get(key, 0) + value
    session.flush()
    if include_diagnostics:
        counts.update(
            calendar_due_diagnostics(
                session, now=current, recovered_leases=recovered_leases
            )
        )
    return counts


def run_calendar_due_pass(
    *,
    now: datetime | None = None,
    limit: int = 100,
    lease_seconds: int = 120,
    include_diagnostics: bool = False,
) -> dict[str, int]:
    from app.config import get_settings
    from app.db import get_session_factory

    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        try:
            result = run_calendar_due_pass_in_session(
                session,
                now=now,
                limit=limit,
                lease_seconds=lease_seconds,
                include_diagnostics=include_diagnostics,
            )
            session.commit()
            return result
        except Exception:
            session.rollback()
            raise


__all__ = [
    "MAX_DUE_BATCH",
    "calendar_due_diagnostics",
    "claim_due_trigger_ids",
    "run_calendar_due_pass",
    "run_calendar_due_pass_in_session",
]
