"""Supervised child default times without control over personal alert consent."""

from __future__ import annotations

import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.calendar import CalendarMember
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.modules import MODULE_CALENDAR
from app.schemas.calendar_alerts import (
    CalendarReminderPreferenceChanges,
    ReminderRuleSchema,
)
from app.schemas.calendar_child_reminders import (
    CalendarChildReminderDefaultChanges,
    CalendarChildReminderRuleTime,
)
from app.services.calendar.access import fail
from app.services.calendar.alert_authorization import active_calendar_user
from app.services.calendar.alert_preferences import (
    StalePreferenceVersion,
    apply_preference_changes,
    get_or_create_preferences,
)
from app.services.calendar.members import calendar_module_access, resolve_person


_PARENT_ROLES = {UserRole.PARENT_ADMIN, UserRole.PARENT}
_TIME_FIELDS = ("amount", "unit", "local_time")


def _target_child_account(
    session: Session, *, actor: User, member_id: str
) -> tuple[CalendarMember, User]:
    can_view, can_manage = calendar_module_access(session, actor)
    if actor.role not in _PARENT_ROLES or not can_view or not can_manage:
        fail("forbidden", "Calendar management access is required.", 403)
    member = resolve_person(session, actor, person_id=member_id, active_only=True)
    if member.kind != "child" or member.child_id is None:
        fail("not_found", "Calendar member not found.", 404)
    child = session.get(Child, member.child_id)
    accounts = list(
        session.scalars(
            select(User)
            .where(
                User.household_id == actor.household_id,
                User.child_id == member.child_id,
                User.role == UserRole.CHILD,
                User.active.is_(True),
            )
            .order_by(User.id)
            .limit(2)
        )
    )
    if (
        child is None
        or not child.active
        or child.household_id != actor.household_id
        or len(accounts) != 1
        or not active_calendar_user(session, accounts[0], actor.household_id)
    ):
        fail("not_found", "Calendar member not found.", 404)
    return member, accounts[0]


def _stored_rules(raw: str) -> list[dict]:
    try:
        value = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        fail("service_unavailable", "Stored reminder defaults are invalid.", 503)
    if not isinstance(value, list):
        fail("service_unavailable", "Stored reminder defaults are invalid.", 503)
    return value


def _pack_rule_times(rules: list[dict]) -> tuple[list[dict], bool]:
    opted_out = any(rule.get("kind") == "none" for rule in rules)
    if opted_out:
        return [], True
    packed: list[dict] = []
    for raw in rules:
        try:
            rule = ReminderRuleSchema.model_validate(raw)
            packed.append(
                CalendarChildReminderRuleTime.model_validate(
                    rule.model_dump(exclude={"channels"}, exclude_none=True)
                ).model_dump(exclude_none=True)
            )
        except (TypeError, ValueError):
            fail("service_unavailable", "Stored reminder defaults are invalid.", 503)
    return packed, False


def child_reminder_defaults(
    session: Session, *, actor: User, member_id: str
) -> dict[str, object]:
    member, child_user = _target_child_account(
        session, actor=actor, member_id=member_id
    )
    preference = get_or_create_preferences(session, user=child_user)
    timed, timed_opted_out = _pack_rule_times(
        _stored_rules(preference.default_timed_rules_json)
    )
    all_day, all_day_opted_out = _pack_rule_times(
        _stored_rules(preference.default_all_day_rules_json)
    )
    return {
        "member_id": member.id,
        "display_name": member.display_name,
        "version": preference.version,
        "default_timed_rules": timed,
        "default_all_day_rules": all_day,
        "timed_opted_out": timed_opted_out,
        "all_day_opted_out": all_day_opted_out,
    }


def _merge_rule_times(
    current: list[dict], requested: list[CalendarChildReminderRuleTime]
) -> list[dict]:
    if any(rule.get("kind") == "none" for rule in current):
        fail(
            "recipient_opted_out",
            "The child has opted out of this reminder default.",
            409,
        )
    if len(current) != len(requested):
        fail("invalid_rule_times", "Only existing reminder times may be changed.", 422)
    merged: list[dict] = []
    for stored_raw, requested_rule in zip(current, requested, strict=True):
        try:
            stored = ReminderRuleSchema.model_validate(stored_raw)
        except (TypeError, ValueError):
            fail("service_unavailable", "Stored reminder defaults are invalid.", 503)
        if stored.kind != requested_rule.kind or stored.id != requested_rule.id:
            fail(
                "invalid_rule_times",
                "Reminder types and identities cannot be changed here.",
                422,
            )
        next_rule = stored.model_dump(exclude_none=True)
        for field in _TIME_FIELDS:
            next_rule.pop(field, None)
        next_rule.update(requested_rule.model_dump(exclude_none=True))
        merged.append(next_rule)
    return merged


def update_child_reminder_defaults_no_commit(
    session: Session,
    *,
    actor: User,
    member_id: str,
    expected_version: int,
    changes: CalendarChildReminderDefaultChanges,
) -> dict[str, object]:
    _, child_user = _target_child_account(session, actor=actor, member_id=member_id)
    preference = get_or_create_preferences(session, user=child_user)
    if preference.version != expected_version:
        fail(
            "stale_version",
            "Child reminder defaults changed before this request.",
            409,
            current_version=preference.version,
        )
    requested = changes.model_dump(exclude_unset=True)
    merged: dict[str, list[dict]] = {}
    for field in ("default_timed_rules", "default_all_day_rules"):
        if field not in requested:
            continue
        current = _stored_rules(getattr(preference, f"{field}_json"))
        rules = getattr(changes, field)
        if rules is None:
            continue
        merged[field] = _merge_rule_times(current, rules)
    try:
        apply_preference_changes(
            session,
            user=child_user,
            expected_version=expected_version,
            changes=CalendarReminderPreferenceChanges.model_validate(merged),
        )
    except StalePreferenceVersion as exc:
        fail(
            "stale_version",
            "Child reminder defaults changed before this request.",
            409,
            current_version=exc.current_version,
        )
    return child_reminder_defaults(session, actor=actor, member_id=member_id)


__all__ = [
    "child_reminder_defaults",
    "update_child_reminder_defaults_no_commit",
]
