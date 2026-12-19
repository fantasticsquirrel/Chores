"""Generic, occurrence-deduplicated Calendar conflict notices."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, timedelta
import hashlib

from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarMember
from app.models.calendar_alerts import CalendarNotificationLink
from app.models.calendar_conflict_scan import CalendarConflictWitness
from app.models.identity import User
from app.models.notifications import Notification
from app.services.calendar.alert_authorization import (
    active_calendar_user,
    conflict_pair_recipient_authorized,
)
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.conflict_discovery import (
    ConflictDiscoveryIncomplete,
    ConflictPair,
    discover_conflict_pairs,
)
from app.services.calendar.read_busy import find_event_occurrence
from app.services.notification_creation import create_notification
from app.services.notification_preferences import get_user_notification_settings

MODULE_CALENDAR = "calendar"
TITLE = "Calendar conflict"
BODY = "A calendar item overlaps another item on your schedule."


def affected_users_for_members(
    session: Session,
    *,
    household_id: int,
    member_ids: Sequence[str],
) -> list[User]:
    members = list(
        session.scalars(
            select(CalendarMember).where(
                CalendarMember.household_id == household_id,
                CalendarMember.id.in_(set(member_ids)),
                CalendarMember.active_until.is_(None),
            )
        )
    )
    user_ids = {row.user_id for row in members if row.user_id is not None}
    child_ids = {row.child_id for row in members if row.child_id is not None}
    if not user_ids and not child_ids:
        return []
    return list(
        session.scalars(
            select(User).where(
                User.household_id == household_id,
                User.active.is_(True),
                or_(
                    User.id.in_(user_ids or {-1}),
                    User.child_id.in_(child_ids or {-1}),
                ),
            )
        )
    )


def _conflict_enabled(session: Session, user: User) -> bool:
    preference = get_or_create_preferences(session, user=user)
    if not preference.conflict_alerts:
        return False
    settings = get_user_notification_settings(session, user.id).get(
        MODULE_CALENDAR, {}
    )
    return settings.get("conflict_alerts") is not False


def _channels(session: Session, user: User) -> set[str]:
    preference = get_or_create_preferences(session, user=user)
    result = {"in_app"}
    if preference.browser_push_state == "enabled":
        result.add("browser_push")
    if preference.native_push_state == "enabled":
        result.add("native_push")
    return result


def _generic_change(
    session: Session,
    *,
    event: CalendarEvent,
    user: User,
    kind: str | None,
) -> Notification | None:
    if kind is None:
        return None
    return session.scalar(
        select(Notification).where(
            Notification.user_id == user.id,
            Notification.household_id == event.household_id,
            Notification.module_key == MODULE_CALENDAR,
            Notification.category == "calendar_change",
            Notification.dedup_key
            == f"calendar:event:{event.id}:v{event.version}:{kind}:{user.id}",
        )
    )


def _witness_conditions(
    *, household_id: int, user_id: int, pair: ConflictPair
) -> tuple[object, ...]:
    return (
        CalendarConflictWitness.household_id == household_id,
        CalendarConflictWitness.user_id == user_id,
        CalendarConflictWitness.left_event_id == pair.left.event_id,
        CalendarConflictWitness.left_occurrence_key == pair.left.occurrence_key,
        CalendarConflictWitness.right_event_id == pair.right.event_id,
        CalendarConflictWitness.right_occurrence_key == pair.right.occurrence_key,
    )


def _insert_witness(
    session: Session,
    *,
    household_id: int,
    user_id: int,
    pair: ConflictPair,
    disposition: str,
) -> tuple[CalendarConflictWitness, bool]:
    existing = session.scalar(
        select(CalendarConflictWitness).where(
            *_witness_conditions(
                household_id=household_id, user_id=user_id, pair=pair
            )
        )
    )
    if existing is not None:
        return existing, False
    try:
        with session.begin_nested():
            witness = CalendarConflictWitness(
                household_id=household_id,
                user_id=user_id,
                left_event_id=pair.left.event_id,
                left_occurrence_key=pair.left.occurrence_key,
                right_event_id=pair.right.event_id,
                right_occurrence_key=pair.right.occurrence_key,
                disposition=disposition,
                expires_at=pair.expires_at,
            )
            session.add(witness)
            session.flush()
        return witness, True
    except IntegrityError:
        witness = session.scalar(
            select(CalendarConflictWitness).where(
                *_witness_conditions(
                    household_id=household_id, user_id=user_id, pair=pair
                )
            )
        )
        if witness is None:
            raise
        return witness, False


def _pair_dedup_key(pair: ConflictPair, user: User) -> str:
    raw = "\0".join((*pair.identity, str(user.id))).encode()
    return f"calendar:conflict-pair:{hashlib.sha256(raw).hexdigest()}"


def _link_key(event: CalendarEvent, occurrence_key: str) -> str | None:
    return occurrence_key if event.recurrence_json is not None else None


def _target_occurrence(
    pair: ConflictPair, target_event_id: str | None
):
    if target_event_id in {pair.left.event_id, pair.right.event_id}:
        return pair.left if pair.left.event_id == target_event_id else pair.right
    return pair.left


def _notice_matches_pair_target(
    session: Session,
    *,
    notification: Notification,
    pair: ConflictPair,
    user: User,
    target_event_id: str | None,
) -> bool:
    occurrence = _target_occurrence(pair, target_event_id)
    event = session.get(CalendarEvent, occurrence.event_id)
    link = session.get(CalendarNotificationLink, notification.id)
    return bool(
        notification.household_id == user.household_id
        and notification.user_id == user.id
        and notification.module_key == MODULE_CALENDAR
        and notification.category == "calendar_conflict"
        and event is not None
        and event.household_id == user.household_id
        and link is not None
        and link.household_id == user.household_id
        and link.user_id == user.id
        and link.invalidated_at is None
        and link.target_kind == "calendar_event"
        and link.event_id == occurrence.event_id
        and link.original_occurrence_key
        == _link_key(event, occurrence.occurrence_key)
    )


def _create_pair_notice(
    session: Session,
    *,
    pair: ConflictPair,
    user: User,
    target_event_id: str | None = None,
    dedup_key: str | None = None,
    generic: Notification | None = None,
) -> Notification | None:
    target_occurrence = _target_occurrence(pair, target_event_id)
    target = session.get(CalendarEvent, target_occurrence.event_id)
    if target is None or target.household_id != user.household_id:
        return None
    logical_key = dedup_key or _pair_dedup_key(pair, user)
    if generic is not None:
        link = session.get(CalendarNotificationLink, generic.id)
        if (
            generic.household_id != user.household_id
            or generic.user_id != user.id
            or generic.module_key != MODULE_CALENDAR
            or generic.category != "calendar_change"
            or link is None
            or link.household_id != user.household_id
            or link.user_id != user.id
            or link.invalidated_at is not None
        ):
            return None
        generic.category = "calendar_conflict"
        generic.title = TITLE
        generic.body = BODY
        generic.dedup_key = logical_key
        generic.expires_at = pair.expires_at
        link.target_kind = "calendar_event"
        link.event_id = target.id
        link.request_id = None
        link.original_occurrence_key = _link_key(
            target, target_occurrence.occurrence_key
        )
        session.flush()
        return generic if _notice_matches_pair_target(
            session,
            notification=generic,
            pair=pair,
            user=user,
            target_event_id=target_event_id,
        ) else None
    notification = create_notification(
        session,
        household_id=user.household_id,
        user_id=user.id,
        module_key=MODULE_CALENDAR,
        category="calendar_conflict",
        title=TITLE,
        body=BODY,
        link_url="",
        dedup_key=logical_key,
        expires_at=pair.expires_at,
        channels=_channels(session, user),
    )
    if notification is None:
        return None
    session.add(
        CalendarNotificationLink(
            notification_id=notification.id,
            household_id=user.household_id,
            user_id=user.id,
            target_kind="calendar_event",
            event_id=target.id,
            original_occurrence_key=_link_key(
                target, target_occurrence.occurrence_key
            ),
        )
    )
    session.flush()
    return notification if _notice_matches_pair_target(
        session,
        notification=notification,
        pair=pair,
        user=user,
        target_event_id=target_event_id,
    ) else None


def record_daily_conflict_notice(
    session: Session,
    *,
    pair: ConflictPair,
    user: User,
) -> bool:
    """Atomically witness and queue one newly discovered occurrence pair."""

    if (
        not active_calendar_user(session, user, user.household_id)
        or not _conflict_enabled(session, user)
        or not conflict_pair_recipient_authorized(
            session, pair=pair, user=user
        )
    ):
        return False
    witness, inserted = _insert_witness(
        session,
        household_id=user.household_id,
        user_id=user.id,
        pair=pair,
        disposition="notified",
    )
    if not inserted:
        return False
    notification = _create_pair_notice(session, pair=pair, user=user)
    if notification is None or not _notice_matches_pair_target(
        session,
        notification=notification,
        pair=pair,
        user=user,
        target_event_id=None,
    ):
        session.delete(witness)
        session.flush()
        return False
    witness.notification_id = notification.id
    session.flush()
    return True


def _immediate_pairs(
    session: Session,
    *,
    root_event: CalendarEvent,
    effective_event: CalendarEvent,
    affected_member_ids: Sequence[str],
    original_occurrence_key: str | None,
) -> list[ConflictPair]:
    if original_occurrence_key is not None:
        occurrence = find_event_occurrence(
            session,
            event=root_event,
            original_occurrence_key=original_occurrence_key,
        )
        range_start = occurrence.start_utc - timedelta(days=1)
        range_end = occurrence.end_utc + timedelta(days=1)
    elif root_event.recurrence_json is not None:
        range_start = root_event.start_utc.replace(
            tzinfo=root_event.start_utc.tzinfo or UTC
        )
        range_end = range_start + timedelta(days=90)
    else:
        range_start = effective_event.start_utc.replace(
            tzinfo=effective_event.start_utc.tzinfo or UTC
        ) - timedelta(days=1)
        range_end = effective_event.end_utc.replace(
            tzinfo=effective_event.end_utc.tzinfo or UTC
        ) + timedelta(days=1)
    return discover_conflict_pairs(
        session,
        household_id=root_event.household_id,
        range_start=range_start,
        range_end=range_end,
        member_ids=affected_member_ids,
        only_event_id=root_event.id,
        require_series=False,
    )


def record_conflict_notices(
    session: Session,
    *,
    actor: User,
    root_event: CalendarEvent,
    affected_member_ids: Sequence[str],
    effective_event: CalendarEvent | None = None,
    original_occurrence_key: str | None = None,
    generic_change_kind: str | None = None,
) -> int:
    """Record current acknowledged pairs and at most one notice per user."""

    if actor.household_id != root_event.household_id or not affected_member_ids:
        return 0
    effective = effective_event or root_event
    pairs = _immediate_pairs(
        session,
        root_event=root_event,
        effective_event=effective,
        affected_member_ids=affected_member_ids,
        original_occurrence_key=original_occurrence_key,
    )
    users_by_member = {
        member_id: affected_users_for_members(
            session,
            household_id=root_event.household_id,
            member_ids=(member_id,),
        )
        for member_id in affected_member_ids
    }
    created = 0
    notified_users: set[int] = set()
    for pair in pairs:
        for user in users_by_member.get(pair.subject_id, ()):
            enabled = (
                active_calendar_user(session, user, root_event.household_id)
                and _conflict_enabled(session, user)
                and conflict_pair_recipient_authorized(
                    session, pair=pair, user=user
                )
            )
            should_notify = enabled and user.id not in notified_users
            witness, inserted = _insert_witness(
                session,
                household_id=root_event.household_id,
                user_id=user.id,
                pair=pair,
                disposition="notified" if should_notify else "acknowledged",
            )
            if not inserted:
                if witness.notification_id is not None:
                    notified_users.add(user.id)
                continue
            if not should_notify:
                continue
            dedup_key = (
                f"calendar:conflict:{root_event.id}:v{root_event.version}:"
                f"{original_occurrence_key or '-'}:{user.id}"
            )
            notification = _create_pair_notice(
                session,
                pair=pair,
                user=user,
                target_event_id=root_event.id,
                dedup_key=dedup_key,
                generic=_generic_change(
                    session,
                    event=root_event,
                    user=user,
                    kind=generic_change_kind,
                ),
            )
            if notification is None or not _notice_matches_pair_target(
                session,
                notification=notification,
                pair=pair,
                user=user,
                target_event_id=root_event.id,
            ):
                witness.disposition = "acknowledged"
                continue
            witness.notification_id = notification.id
            notified_users.add(user.id)
            created += 1
    session.flush()
    return created


__all__ = [
    "affected_users_for_members",
    "record_conflict_notices",
    "record_daily_conflict_notice",
]
