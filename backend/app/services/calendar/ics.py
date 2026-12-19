from __future__ import annotations

from datetime import UTC, datetime, timedelta
import hashlib
import json
from typing import Any, Mapping, Sequence
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.calendar_ics import CalendarIcsImportPreview
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.schemas.calendar import EventChanges, EventWrite
from app.schemas.calendar_ics import IcsCommitSelection
from app.services.calendar.access import (
    CalendarError,
    can_view_event,
    fail,
    require_event_manage,
)
from app.services.calendar.ics_export import export_ics as _export_ics
from app.services.calendar.ics_commit_validation import validated_commit_items
from app.services.calendar.ics_parse import parse_ics
from app.services.calendar.ics_types import (
    IcsCommitResult,
    IcsImportResult,
    IcsPreviewResult,
)
from app.services.calendar.writing import create_event_no_commit, update_event_no_commit


PREVIEW_LIFETIME = timedelta(minutes=15)
MAX_ACTIVE_PREVIEWS = 20
_INTERNAL_ITEM_KEYS = {
    "component_index",
    "source_uid",
    "unknown_tzid",
    "duplicate_event_id",
    "duplicate_event_version",
}


def _now(value: datetime | None) -> datetime:
    current = value or datetime.now(UTC)
    return current.replace(tzinfo=UTC) if current.tzinfo is None else current.astimezone(UTC)


def _as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _hash(value: Any) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    return hashlib.sha256(encoded).hexdigest()


def _source_key(user_id: int, uid: str) -> str:
    digest = hashlib.sha256(
        f"calendar-ics-import-source-v1\0{user_id}\0{uid}".encode()
    ).hexdigest()
    return f"ics-{digest}@calendar.family-manager.local"


def _public_item(item: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in item.items() if key not in _INTERNAL_ITEM_KEYS}


def _stored(preview: CalendarIcsImportPreview) -> dict[str, Any]:
    try:
        value = json.loads(preview.preview_json)
    except (TypeError, ValueError):
        fail("service_unavailable", "Stored import preview is invalid.", 503)
    if not isinstance(value, dict) or not isinstance(value.get("items"), list):
        fail("service_unavailable", "Stored import preview is invalid.", 503)
    return value


def _preview_result(preview: CalendarIcsImportPreview) -> IcsPreviewResult:
    stored = _stored(preview)
    return IcsPreviewResult(
        id=preview.id,
        expires_at=_as_utc(preview.expires_at),
        timezone_choices_required=stored.get("timezone_choices_required", []),
        items=[_public_item(item) for item in stored["items"]],
        skipped=stored.get("skipped", []),
    )


def _require_parent(identity: User) -> None:
    if identity.role not in {UserRole.PARENT_ADMIN, UserRole.PARENT}:
        fail("forbidden", "Only a parent may import calendar files.", 403)


def _local_bounds(item: Mapping[str, Any]) -> tuple[datetime, datetime]:
    event_time = item["time"]
    zone = ZoneInfo(event_time["timezone"])
    if event_time["all_day"]:
        start = datetime.fromisoformat(event_time["start"])
        end = datetime.fromisoformat(event_time["end"])
    else:
        start = datetime.fromisoformat(event_time["start"])
        end = datetime.fromisoformat(event_time["end"])
    return start.replace(tzinfo=zone).astimezone(UTC), end.replace(tzinfo=zone).astimezone(UTC)


def _annotate_conflicts(session: Session, identity: User, items: list[dict[str, Any]]) -> None:
    if not items:
        return
    bounds = [_local_bounds(item) for item in items]
    earliest = min(start for start, _ in bounds)
    latest = max(end for _, end in bounds)
    if latest - earliest > timedelta(days=366):
        for item in items:
            item["warnings"].append("Conflict count was not checked across this wide date span.")
        return
    existing = list(
        session.scalars(
            select(CalendarEvent)
            .where(
                CalendarEvent.household_id == identity.household_id,
                CalendarEvent.deleted_at.is_(None),
                CalendarEvent.status != "cancelled",
                CalendarEvent.start_utc < latest,
                CalendarEvent.end_utc > earliest,
            )
            .order_by(CalendarEvent.start_utc, CalendarEvent.id)
            .limit(2001)
        )
    )
    crowded = len(existing) > 2000
    authorized = [event for event in existing[:2000] if can_view_event(session, event=event, actor=identity)]
    for item, (start, end) in zip(items, bounds, strict=True):
        item["conflict_count"] = sum(
            _as_utc(event.start_utc) < end and _as_utc(event.end_utc) > start
            for event in authorized
        )
        if crowded:
            item["warnings"].append("Conflict count may be incomplete in this crowded date range.")


def preview_ics_import(
    session: Session,
    *,
    identity: User,
    payload: bytes,
    operation_id: str,
    default_timezone: str,
    now: datetime | None = None,
) -> IcsPreviewResult:
    _require_parent(identity)
    if not 1 <= len(operation_id) <= 200:
        fail("validation_error", "operation_id is required and may be at most 200 characters.", 422)
    current = _now(now)
    session.execute(
        delete(CalendarIcsImportPreview)
        .where(
            CalendarIcsImportPreview.household_id == identity.household_id,
            CalendarIcsImportPreview.owner_user_id == identity.id,
            CalendarIcsImportPreview.expires_at <= current,
        )
        .execution_options(synchronize_session=False)
    )
    request_hash = _hash(
        {"payload_sha256": hashlib.sha256(payload).hexdigest(), "default_timezone": default_timezone}
    )
    existing = session.scalar(
        select(CalendarIcsImportPreview).where(
            CalendarIcsImportPreview.household_id == identity.household_id,
            CalendarIcsImportPreview.owner_user_id == identity.id,
            CalendarIcsImportPreview.operation_id == operation_id,
        )
    )
    if existing is not None:
        if existing.request_hash != request_hash:
            fail("operation_reused", "operation_id was already used with different input.", 409)
        if _as_utc(existing.expires_at) <= current:
            fail("not_found", "Import preview not found.", 404)
        return _preview_result(existing)
    active_count = session.scalar(
        select(func.count(CalendarIcsImportPreview.id)).where(
            CalendarIcsImportPreview.household_id == identity.household_id,
            CalendarIcsImportPreview.owner_user_id == identity.id,
            CalendarIcsImportPreview.expires_at > current,
            CalendarIcsImportPreview.committed_at.is_(None),
        )
    )
    if int(active_count or 0) >= MAX_ACTIVE_PREVIEWS:
        fail(
            "import_preview_limit",
            "Finish or wait for an existing import preview before starting another.",
            429,
        )
    parsed = parse_ics(payload, default_timezone=default_timezone)
    for item in parsed.items:
        source_key = _source_key(identity.id, item["source_uid"])
        duplicate = session.scalar(
            select(CalendarEvent)
            .where(
                CalendarEvent.household_id == identity.household_id,
                CalendarEvent.source_uid == source_key,
                CalendarEvent.deleted_at.is_(None),
            )
            .order_by(CalendarEvent.created_at, CalendarEvent.id)
            .limit(1)
        )
        item["source_uid"] = source_key
        if duplicate is not None:
            item["duplicate"] = True
            item["duplicate_event_id"] = duplicate.id
            item["duplicate_event_version"] = duplicate.version
            try:
                require_event_manage(session, event=duplicate, actor=identity)
                item["action"] = "review_update"
            except CalendarError as exc:
                if exc.code not in {"forbidden", "not_found"}:
                    raise
                item["action"] = "skip"
    _annotate_conflicts(session, identity, parsed.items)
    stored = {
        "items": parsed.items,
        "skipped": parsed.skipped,
        "timezone_choices_required": parsed.timezone_choices_required,
    }
    preview = CalendarIcsImportPreview(
        household_id=identity.household_id,
        owner_user_id=identity.id,
        operation_id=operation_id,
        request_hash=request_hash,
        preview_json=json.dumps(stored, sort_keys=True, separators=(",", ":")),
        expires_at=current + PREVIEW_LIFETIME,
    )
    session.add(preview)
    session.flush()
    return _preview_result(preview)


def _selection_data(value: IcsCommitSelection | Mapping[str, Any]) -> IcsCommitSelection:
    return value if isinstance(value, IcsCommitSelection) else IcsCommitSelection.model_validate(value)


def _event_write(item: Mapping[str, Any], selection: IcsCommitSelection) -> EventWrite:
    event_time = dict(item["time"])
    if item.get("unknown_tzid") and selection.timezone is None:
        fail("validation_error", "Choose a time zone for every unknown TZID.", 422)
    if selection.timezone is not None:
        event_time["timezone"] = selection.timezone
    data = {
        "title": item["title"],
        "scope": "family" if selection.publish else "personal",
        "time": event_time,
        "viewer_member_ids": [],
        "participants": [],
        "guests": [],
        "description": item.get("description"),
        "place": item.get("place"),
        "tags": [],
        "busy_mode": "busy",
        "recurrence": item.get("recurrence"),
        "transport_legs": [],
        "resource_reservations": [],
        "reminder_rules": [],
        "screen_publication": {"mode": "hidden"},
        "source_links": [],
    }
    return EventWrite.model_validate(data)


def _commit_result(preview: CalendarIcsImportPreview, *, replayed: bool) -> IcsCommitResult:
    try:
        result = json.loads(preview.commit_result_json or "")
        return IcsCommitResult(
            created_event_ids=list(result["created_event_ids"]),
            updated_event_ids=list(result["updated_event_ids"]),
            skipped_count=int(result["skipped_count"]),
            replayed=replayed,
        )
    except (KeyError, TypeError, ValueError):
        fail("service_unavailable", "Stored import result is invalid.", 503)


def commit_ics_import_no_commit(
    session: Session,
    *,
    identity: User,
    preview_id: str,
    operation_id: str,
    selections: Sequence[IcsCommitSelection | Mapping[str, Any]],
    now: datetime | None = None,
) -> IcsCommitResult:
    _require_parent(identity)
    if not 1 <= len(operation_id) <= 200:
        fail(
            "validation_error",
            "operation_id is required and may be at most 200 characters.",
            422,
        )
    normalized = [_selection_data(value) for value in selections]
    ids = [value.item_id for value in normalized]
    if len(ids) != len(set(ids)):
        fail("validation_error", "Each preview item may be selected only once.", 422)
    request_hash = _hash([value.model_dump(mode="json") for value in normalized])
    current = _now(now)
    preview = session.scalar(
        select(CalendarIcsImportPreview).where(
            CalendarIcsImportPreview.id == preview_id,
            CalendarIcsImportPreview.household_id == identity.household_id,
            CalendarIcsImportPreview.owner_user_id == identity.id,
        )
    )
    if preview is None or _as_utc(preview.expires_at) <= current:
        fail("not_found", "Import preview not found.", 404)
    if preview.committed_at is not None:
        if preview.commit_operation_id != operation_id or preview.commit_request_hash != request_hash:
            fail("operation_reused", "Import preview was already committed differently.", 409)
        return _commit_result(preview, replayed=True)
    stored = _stored(preview)
    checked = validated_commit_items(
        session,
        identity=identity,
        stored=stored,
        selections=normalized,
    )
    claimed = session.execute(
        update(CalendarIcsImportPreview)
        .where(
            CalendarIcsImportPreview.id == preview.id,
            CalendarIcsImportPreview.committed_at.is_(None),
            CalendarIcsImportPreview.expires_at > current,
        )
        .values(
            committed_at=current,
            commit_operation_id=operation_id,
            commit_request_hash=request_hash,
        )
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount != 1:
        session.expire(preview)
        session.refresh(preview)
        if preview.commit_operation_id == operation_id and preview.commit_request_hash == request_hash:
            return _commit_result(preview, replayed=True)
        fail("operation_reused", "Import preview was already committed differently.", 409)
    session.expire(preview)
    session.refresh(preview)
    by_id = {item["id"]: item for item in stored["items"]}
    created: list[str] = []
    updated: list[str] = []
    skipped = len(by_id) - len(normalized) + len(stored.get("skipped", []))
    for selection, item, duplicate in checked:
        if selection.action == "skip":
            skipped += 1
            continue
        write = _event_write(item, selection)
        if selection.action == "create":
            event = create_event_no_commit(
                session,
                household_id=identity.household_id,
                identity=identity,
                data=write,
            )
            event.source_uid = item["source_uid"]
            session.flush()
            created.append(event.id)
            continue
        assert duplicate is not None
        changes = EventChanges.model_validate(
            {
                "title": write.title,
                "time": write.time.model_dump(mode="json"),
                "description": write.description,
                "place": write.place,
                "recurrence": write.recurrence.model_dump(mode="json") if write.recurrence else None,
            }
        )
        update_event_no_commit(
            session,
            event=duplicate,
            identity=identity,
            data=changes,
            expected_version=int(item["duplicate_event_version"]),
        )
        updated.append(duplicate.id)
    result = IcsCommitResult(created, updated, skipped)
    preview.commit_result_json = json.dumps(result.result_dict(), sort_keys=True, separators=(",", ":"))
    # Clear normalized source material immediately after a successful one-time commit.
    preview.preview_json = json.dumps({"items": [], "skipped": [], "timezone_choices_required": []})
    session.flush()
    return result


def import_ics_no_commit(
    session: Session,
    *,
    identity: User,
    payload: bytes,
    idempotency_key: str | None = None,
) -> IcsImportResult:
    household = session.get(Household, identity.household_id)
    if household is None:
        fail("not_found", "Household not found.", 404)
    key = idempotency_key or f"compat-{hashlib.sha256(payload).hexdigest()}"
    preview = preview_ics_import(
        session,
        identity=identity,
        payload=payload,
        operation_id=key[:200],
        default_timezone=household.timezone,
    )
    selections = [
        {"item_id": item["id"], "action": "create", "timezone": None, "publish": False}
        for item in preview.items
    ]
    result = commit_ics_import_no_commit(
        session,
        identity=identity,
        preview_id=preview.id,
        operation_id=(key + "-commit")[:200],
        selections=selections,
    )
    return IcsImportResult(
        preview_id=preview.id,
        created_event_ids=result.created_event_ids,
        updated_event_ids=result.updated_event_ids,
        skipped_count=result.skipped_count,
    )


def export_ics(*args: Any, **kwargs: Any) -> bytes:
    return _export_ics(*args, **kwargs)
