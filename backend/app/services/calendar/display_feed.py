from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
import hashlib
import json
from zoneinfo import ZoneInfo

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent, CalendarMember
from app.models.calendar_display import CalendarDisplay
from app.models.identity import User
from app.modules import MODULE_CALENDAR, MODULE_CHORES
from app.schemas.calendar_display import (
    DisplayChoreCount,
    DisplayFeed,
    DisplayFeedItem,
    DisplayPolicy,
    PublicDisplayFeed,
    PublicDisplayPolicy,
)
from app.services.calendar.access import fail
from app.services.calendar.layers_chores import (
    LayerProjectionIncomplete,
    chore_counts_for_display,
)
from app.services.calendar.read import fetch_household_occurrences
from app.services.modules import ModuleService


@dataclass(frozen=True)
class SafeDisplayOccurrence:
    opaque_key: str
    original_occurrence_key: str
    start: str | date
    end: str | date
    all_day: bool
    publication_mode: str
    title: str
    safe_label: str | None
    scope: str
    member_ids: tuple[str, ...]
    member_accents: tuple[str, ...]


def _preset_range(preset: str, household_day: date) -> tuple[date, date]:
    if preset == "today":
        return household_day, household_day + timedelta(days=1)
    if preset == "week":
        return household_day, household_day + timedelta(days=7)
    start_day = household_day.replace(day=1)
    if start_day.month == 12:
        return start_day, date(start_day.year + 1, 1, 1)
    return start_day, date(start_day.year, start_day.month + 1, 1)


def display_range(
    *, policy: DisplayPolicy, household_timezone: str, now: datetime
) -> tuple[datetime, datetime]:
    zone = ZoneInfo(household_timezone)
    household_day = now.astimezone(zone).date()
    presets = set((policy.preset, *policy.rotate_presets))
    windows = [_preset_range(preset, household_day) for preset in presets]
    start_day = min(start for start, _ in windows)
    end_day = max(end for _, end in windows)
    return (
        datetime.combine(start_day, time.min, zone).astimezone(UTC),
        datetime.combine(end_day, time.min, zone).astimezone(UTC),
    )


def load_safe_occurrences(
    session: Session,
    *,
    household_id: int,
    policy: DisplayPolicy,
    household_timezone: str,
    now: datetime,
) -> list[SafeDisplayOccurrence]:
    start, end = display_range(
        policy=policy, household_timezone=household_timezone, now=now
    )
    occurrences = fetch_household_occurrences(
        session,
        household_id=household_id,
        range_start=start,
        range_end=end,
        person_ids=policy.member_ids or None,
        limit=2001,
    )
    if len(occurrences) > 2000:
        fail(
            "display_feed_too_large",
            "Narrow the display policy to at most 2,000 visible occurrences.",
            422,
        )
    event_ids = {row.effective_event_id for row in occurrences}
    events = {
        event.id: event
        for event in session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.household_id == household_id,
                CalendarEvent.id.in_(event_ids or {""}),
            )
        )
    }
    member_ids = {person for row in occurrences for person in row.person_ids}
    current_day = now.astimezone(ZoneInfo(household_timezone)).date()
    active_members = {
        member_id
        for member_id in session.scalars(
            select(CalendarMember.id).where(
                CalendarMember.household_id == household_id,
                CalendarMember.id.in_(member_ids or {""}),
                or_(
                    CalendarMember.active_from.is_(None),
                    CalendarMember.active_from <= current_day,
                ),
                or_(
                    CalendarMember.active_until.is_(None),
                    CalendarMember.active_until > current_day,
                ),
            )
        )
    }
    display_zone = ZoneInfo(household_timezone)
    safe: list[SafeDisplayOccurrence] = []
    for row in occurrences:
        event = events.get(row.effective_event_id)
        if event is None:
            continue
        active_member_ids = tuple(
            member_id for member_id in row.person_ids if member_id in active_members
        )
        if event.scope != "family" and not active_member_ids:
            continue
        local_start = row.start_utc.astimezone(display_zone)
        local_end = row.end_utc.astimezone(display_zone)
        start_value: str | date
        end_value: str | date
        if event.all_day:
            start_value = local_start.date()
            end_value = local_end.date()
        else:
            start_value = local_start.replace(tzinfo=None).isoformat(timespec="minutes")
            end_value = local_end.replace(tzinfo=None).isoformat(timespec="minutes")
        safe.append(
            SafeDisplayOccurrence(
                opaque_key=f"{row.effective_event_id}\0{row.original_occurrence_key}",
                original_occurrence_key=row.original_occurrence_key,
                start=start_value,
                end=end_value,
                all_day=event.all_day,
                publication_mode=event.screen_mode,
                title=event.title,
                safe_label=event.screen_safe_label,
                scope=event.scope,
                member_ids=active_member_ids,
                member_accents=(),
            )
        )
    return safe


def load_chore_counts(
    session: Session,
    *,
    household_id: int,
    policy: DisplayPolicy,
    household_timezone: str,
    now: datetime,
) -> list[DisplayChoreCount]:
    if "chore_counts" not in policy.layers:
        return []
    start_utc, end_utc = display_range(
        policy=policy, household_timezone=household_timezone, now=now
    )
    zone = ZoneInfo(household_timezone)
    allowed_child_ids: set[int] | None = None
    if policy.member_ids:
        allowed_child_ids = set(
            session.scalars(
                select(CalendarMember.child_id).where(
                    CalendarMember.household_id == household_id,
                    CalendarMember.id.in_(policy.member_ids),
                    CalendarMember.child_id.is_not(None),
                )
            )
        )
    try:
        counts = chore_counts_for_display(
            session,
            household_id=household_id,
            start=start_utc.astimezone(zone).date(),
            end=end_utc.astimezone(zone).date(),
            allowed_child_ids=allowed_child_ids,
        )
    except (LayerProjectionIncomplete, ValueError):
        fail(
            "display_feed_too_large",
            "Narrow the display policy so aggregate chore counts are complete.",
            422,
        )
    return [DisplayChoreCount.model_validate(item, from_attributes=True) for item in counts]


def _next_boundary(policy: DisplayPolicy, *, zone: ZoneInfo, now: datetime) -> datetime:
    local_now = now.astimezone(zone)
    candidates = [
        datetime.combine(local_now.date() + timedelta(days=1), time.min, zone)
    ]
    if policy.sleep_schedule.enabled:
        sleep_zone = ZoneInfo(policy.sleep_schedule.timezone)
        sleep_now = now.astimezone(sleep_zone)
        for value in (policy.sleep_schedule.start, policy.sleep_schedule.end):
            hour, minute = (int(part) for part in value.split(":"))
            candidate = datetime.combine(
                sleep_now.date(), time(hour, minute), sleep_zone
            )
            if candidate <= sleep_now:
                candidate += timedelta(days=1)
            candidates.append(candidate)
    return min(candidate.astimezone(UTC) for candidate in candidates)


def _safe_item_id(item_salt: str, opaque_key: str) -> str:
    return hashlib.sha256(
        f"calendar-display-item-v1\0{item_salt}\0{opaque_key}".encode()
    ).hexdigest()[:32]


def _safe_occurrence_key(item_salt: str, opaque_key: str) -> str:
    return hashlib.sha256(
        f"calendar-display-occurrence-v1\0{item_salt}\0{opaque_key}".encode()
    ).hexdigest()[:32]


def build_safe_feed(
    *,
    item_salt: str,
    household_timezone: str,
    policy: DisplayPolicy,
    policy_version: int,
    credential_expires_at: datetime,
    occurrences: list[SafeDisplayOccurrence],
    chore_counts: list[DisplayChoreCount],
    now: datetime,
    include_management_policy: bool = False,
) -> DisplayFeed | PublicDisplayFeed:
    if credential_expires_at.tzinfo is None:
        credential_expires_at = credential_expires_at.replace(tzinfo=UTC)
    selected = set(policy.member_ids)
    items: list[DisplayFeedItem] = []
    seen_item_ids: set[str] = set()
    for occurrence in occurrences if "events" in policy.layers else ():
        if selected and not selected.intersection(occurrence.member_ids):
            continue
        if occurrence.scope == "personal":
            continue
        if occurrence.publication_mode == "safe_label" and occurrence.safe_label:
            label = occurrence.safe_label
        elif occurrence.publication_mode == "title" and occurrence.scope == "family":
            label = occurrence.title
        else:
            continue
        item_id = _safe_item_id(item_salt, occurrence.opaque_key)
        if item_id in seen_item_ids:
            continue
        seen_item_ids.add(item_id)
        items.append(
            DisplayFeedItem(
                id=item_id,
                original_occurrence_key=_safe_occurrence_key(
                    item_salt, occurrence.opaque_key
                ),
                start=occurrence.start,
                end=occurrence.end,
                all_day=occurrence.all_day,
                safe_label=label,
                member_accents=[],
            )
        )
    items.sort(key=lambda item: (str(item.start), item.id))
    zone = ZoneInfo(household_timezone)
    valid_until = min(
        now + timedelta(minutes=5),
        credential_expires_at,
        _next_boundary(policy, zone=zone, now=now),
    )
    response_policy = (
        policy
        if include_management_policy
        else PublicDisplayPolicy.model_validate(
            policy.model_dump(exclude={"member_ids"})
        )
    )
    feed_type = DisplayFeed if include_management_policy else PublicDisplayFeed
    return feed_type(
        generated_at=now,
        valid_until=valid_until,
        credential_expires_at=credential_expires_at,
        household_date=now.astimezone(zone).date(),
        timezone=household_timezone,
        preset=policy.preset,
        policy=response_policy,
        policy_version=policy_version,
        items=items,
        chore_counts=chore_counts if "chore_counts" in policy.layers else None,
    )


def feed_etag(feed: DisplayFeed | PublicDisplayFeed) -> str:
    payload = feed.model_dump(mode="json")
    for transient in ("generated_at", "valid_until", "credential_expires_at"):
        payload.pop(transient, None)
    digest = hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return f'"{digest}"'


def current_display_feed(
    session: Session,
    *,
    display: CalendarDisplay,
    household_timezone: str,
    now: datetime,
) -> tuple[PublicDisplayFeed, str]:
    policy = DisplayPolicy.model_validate_json(display.policy_json)
    had_member_filter = bool(policy.member_ids)
    approver = session.get(User, display.approved_by_user_id)
    module_service = ModuleService()
    calendar_allowed = (
        approver is not None
        and approver.active
        and approver.household_id == display.household_id
        and module_service.can_access_module(
            session, approver, MODULE_CALENDAR, manage=True
        )
    )
    if not calendar_allowed:
        fail("device_revoked", "Display authorization is no longer valid.", 401)
    chore_counts_allowed = module_service.can_access_module(
        session, approver, MODULE_CHORES, manage=False
    )
    if "chore_counts" in policy.layers and not chore_counts_allowed:
        remaining_layers = [layer for layer in policy.layers if layer != "chore_counts"]
        if not remaining_layers:
            fail("device_revoked", "Display authorization is no longer valid.", 401)
        policy = policy.model_copy(update={"layers": remaining_layers})
    current_day = now.astimezone(ZoneInfo(household_timezone)).date()
    if policy.member_ids:
        active = set(
            session.scalars(
                select(CalendarMember.id).where(
                    CalendarMember.household_id == display.household_id,
                    CalendarMember.id.in_(policy.member_ids),
                    or_(
                        CalendarMember.active_from.is_(None),
                        CalendarMember.active_from <= current_day,
                    ),
                    or_(
                        CalendarMember.active_until.is_(None),
                        CalendarMember.active_until > current_day,
                    ),
                )
            )
        )
        policy = policy.model_copy(
            update={
                "member_ids": [
                    member_id for member_id in policy.member_ids if member_id in active
                ]
            }
        )
    if had_member_filter and not policy.member_ids:
        occurrences = []
        chore_counts = []
    else:
        occurrences = (
            load_safe_occurrences(
                session,
                household_id=display.household_id,
                policy=policy,
                household_timezone=household_timezone,
                now=now,
            )
            if "events" in policy.layers
            else []
        )
        chore_counts = (
            load_chore_counts(
                session,
                household_id=display.household_id,
                policy=policy,
                household_timezone=household_timezone,
                now=now,
            )
            if chore_counts_allowed
            else []
        )
    assert display.credential_expires_at is not None
    feed = build_safe_feed(
        item_salt=display.feed_item_salt,
        household_timezone=household_timezone,
        policy=policy,
        policy_version=display.policy_version,
        credential_expires_at=display.credential_expires_at,
        occurrences=occurrences,
        chore_counts=chore_counts,
        now=now,
    )
    if not isinstance(feed, PublicDisplayFeed):
        raise AssertionError("Device feed must use the public display contract.")
    return feed, feed_etag(feed)
