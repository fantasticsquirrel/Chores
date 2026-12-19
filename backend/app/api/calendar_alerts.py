from __future__ import annotations

from datetime import UTC, datetime
import hashlib
import json

from fastapi import APIRouter, Depends, HTTPException, Path
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_module_view
from app.api.calendar_child_reminders import router as child_reminders_router
from app.models.calendar_alerts import (
    CalendarAlertOperation,
    CalendarReminderTrigger,
)
from app.models.enums import UserRole
from app.models.identity import User
from app.models.notifications import NotificationPreference
from app.modules import MODULE_CALENDAR
from app.schemas.calendar_alerts import (
    CalendarReminderDismiss,
    CalendarReminderPreferenceUpdate,
    CalendarReminderPreferencesResponse,
    CalendarReminderSnooze,
)
from app.services.calendar.alert_preferences import (
    StalePreferenceVersion,
    apply_preference_changes,
    get_or_create_preferences,
    pack_preferences,
)
from app.services.calendar.reminder_actions import (
    ReminderNotFound,
    dismiss_reminder_no_commit,
    snooze_reminder_no_commit,
    owned_trigger,
)
from app.services.notification_preferences import get_user_notification_settings

router = APIRouter()
router.include_router(child_reminders_router)
_ROLES = (UserRole.PARENT_ADMIN, UserRole.PARENT, UserRole.CHILD)
_view = require_module_view(MODULE_CALENDAR, *_ROLES)


def _canonical_hash(value: object) -> str:
    raw = json.dumps(value, separators=(",", ":"), sort_keys=True, default=str).encode()
    return hashlib.sha256(raw).hexdigest()


def _replay(session: Session, *, user: User, action: str, operation_id: str, body: object) -> dict | None:
    row = session.scalar(select(CalendarAlertOperation).where(
        CalendarAlertOperation.user_id == user.id,
        CalendarAlertOperation.action == action,
        CalendarAlertOperation.operation_id == operation_id,
    ))
    if row is None:
        return None
    if row.request_hash != _canonical_hash(body):
        raise HTTPException(409, detail={"code": "operation_reused", "message": "operation_id was reused with different input."})
    response = json.loads(row.response_json)
    response["replayed"] = True
    return response


def _finish(session: Session, *, user: User, action: str, operation_id: str, body: object, response: dict) -> dict:
    session.add(CalendarAlertOperation(
        user_id=user.id,
        action=action,
        operation_id=operation_id,
        request_hash=_canonical_hash(body),
        response_json=json.dumps(response, separators=(",", ":"), sort_keys=True, default=str),
    ))
    session.commit()
    return response


def _sync_compatibility_preference(session: Session, *, user: User, packed: dict) -> None:
    row = session.get(NotificationPreference, {"user_id": user.id, "module_key": MODULE_CALENDAR})
    channels = {item["channel"]: item["state"] for item in packed["channel_states"]}
    current = get_user_notification_settings(session, user.id)[MODULE_CALENDAR]
    settings = {
        "in_app_enabled": current.get("in_app_enabled") is not False,
        "browser_push_enabled": channels["browser_push"] == "enabled",
        "native_push_enabled": channels["native_push"] == "enabled",
        "invitations": packed["invitations"],
        "upcoming": packed["upcoming"],
        "request_decisions": packed["request_decisions"],
        "changes": packed["changes"],
        "cancellations": packed["cancellations"],
        "conflict_alerts": packed["conflict_alerts"],
        "morning_digest": packed["morning_digest"],
        "weekly_digest": packed["weekly_digest"],
        "quiet_hours_enabled": packed["quiet_hours"]["enabled"],
        "quiet_hours_start": packed["quiet_hours"]["start"],
        "quiet_hours_end": packed["quiet_hours"]["end"],
        "quiet_hours_timezone": packed["quiet_hours"]["timezone"],
    }
    now = datetime.now(UTC)
    if row is None:
        session.add(NotificationPreference(
            user_id=user.id, module_key=MODULE_CALENDAR,
            settings_json=json.dumps(settings, separators=(",", ":"), sort_keys=True), updated_at=now,
        ))
    else:
        row.settings_json, row.updated_at = json.dumps(settings, separators=(",", ":"), sort_keys=True), now
    session.flush()


@router.get("/reminder-preferences", response_model=CalendarReminderPreferencesResponse)
def reminder_preferences(
    session: Session = Depends(get_db_session),
    user: User = Depends(_view),
) -> dict:
    row = get_or_create_preferences(session, user=user)
    settings = get_user_notification_settings(session, user.id)[MODULE_CALENDAR]
    candidates = session.scalars(select(CalendarReminderTrigger).where(
        CalendarReminderTrigger.user_id == user.id,
        CalendarReminderTrigger.state == "scheduled",
        CalendarReminderTrigger.expires_at > datetime.now(UTC).replace(tzinfo=None),
    ).order_by(CalendarReminderTrigger.due_at, CalendarReminderTrigger.id)).all()
    session.commit()
    response: dict = {"preferences": pack_preferences(row, settings=settings)}
    states = {item["channel"]: item["state"] for item in response["preferences"]["channel_states"]}
    for next_trigger in candidates:
        try:
            owned_trigger(session, user=user, reminder_id=next_trigger.id)
        except ReminderNotFound:
            continue
        channels = [item for item in json.loads(next_trigger.channels_json) if states.get(item) == "enabled"]
        if not channels:
            continue
        at = next_trigger.due_at.replace(tzinfo=UTC) if next_trigger.due_at.tzinfo is None else next_trigger.due_at.astimezone(UTC)
        response["next_alert"] = {"at": at, "channel": channels[0], "state": states[channels[0]]}
        break
    return response


@router.patch("/reminder-preferences")
def update_reminder_preferences(
    payload: CalendarReminderPreferenceUpdate,
    session: Session = Depends(get_db_session),
    user: User = Depends(_view),
) -> dict:
    body = payload.model_dump(mode="json")
    replay = _replay(session, user=user, action="preference_update", operation_id=payload.operation_id, body=body)
    if replay is not None:
        return replay
    try:
        row = apply_preference_changes(
            session, user=user, expected_version=payload.expected_version, changes=payload.changes
        )
    except StalePreferenceVersion as exc:
        raise HTTPException(409, detail={"code": "stale_version", "current_version": exc.current_version}) from exc
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    packed = pack_preferences(row)
    _sync_compatibility_preference(session, user=user, packed=packed)
    packed = pack_preferences(
        row,
        settings=get_user_notification_settings(session, user.id)[MODULE_CALENDAR],
    )
    response = {"result": packed, "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return _finish(session, user=user, action="preference_update", operation_id=payload.operation_id, body=body, response=response)


@router.post("/reminders/{reminder_id}/snooze")
def snooze_reminder(
    payload: CalendarReminderSnooze,
    reminder_id: str = Path(min_length=1, max_length=36),
    session: Session = Depends(get_db_session),
    user: User = Depends(_view),
) -> dict:
    body = payload.model_dump(mode="json") | {"reminder_id": reminder_id}
    try:
        owned_trigger(session, user=user, reminder_id=reminder_id)
    except ReminderNotFound as exc:
        raise HTTPException(404, "Reminder not found.") from exc
    replay = _replay(session, user=user, action="snooze", operation_id=payload.operation_id, body=body)
    if replay is not None:
        return replay
    try:
        trigger = snooze_reminder_no_commit(
            session, user=user, reminder_id=reminder_id, until=payload.until
        )
    except ReminderNotFound as exc:
        raise HTTPException(404, "Reminder not found.") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    until = trigger.snoozed_until.replace(tzinfo=UTC)
    result = {"id": trigger.id, "state": "scheduled", "snoozed_until": until.isoformat().replace("+00:00", "Z")}
    response = {"result": result, "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return _finish(session, user=user, action="snooze", operation_id=payload.operation_id, body=body, response=response)


@router.post("/reminders/{reminder_id}/dismiss")
def dismiss_reminder(
    payload: CalendarReminderDismiss,
    reminder_id: str = Path(min_length=1, max_length=36),
    session: Session = Depends(get_db_session),
    user: User = Depends(_view),
) -> dict:
    body = payload.model_dump(mode="json") | {"reminder_id": reminder_id}
    try:
        owned_trigger(session, user=user, reminder_id=reminder_id)
    except ReminderNotFound as exc:
        raise HTTPException(404, "Reminder not found.") from exc
    replay = _replay(session, user=user, action="dismiss", operation_id=payload.operation_id, body=body)
    if replay is not None:
        return replay
    try:
        trigger = dismiss_reminder_no_commit(
            session, user=user, reminder_id=reminder_id, mute_series=payload.mute_series
        )
    except ReminderNotFound as exc:
        raise HTTPException(404, "Reminder not found.") from exc
    response = {"result": {"id": trigger.id, "state": "dismissed", "mute_series": payload.mute_series}, "operation_id": payload.operation_id, "replayed": False, "affected_dates": []}
    return _finish(session, user=user, action="dismiss", operation_id=payload.operation_id, body=body, response=response)
