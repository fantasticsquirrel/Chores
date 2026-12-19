from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.schemas.calendar import EventChanges, EventWrite
from app.schemas.calendar_schedule import (
    AvailabilityExclude,
    AvailabilityProposedCandidate,
    AvailabilityRequest,
)
from app.services.calendar.access import (
    actor_member,
    calendar_module_access,
    fail,
    pack_event,
    require_event_manage,
    require_event_view,
    resolve_person,
)
from app.services.calendar.availability import calculate_availability
from app.services.calendar.events import cancel_event_no_commit, update_with_scope_no_commit
from app.services.calendar.read import get_event_for_household
from app.services.calendar.recurrence_lifecycle import canonical_occurrence_key
from app.services.calendar.requests_occurrence_promotion import (
    promote_personal_occurrence_no_commit,
)
from app.services.calendar.requests_types import ConflictApprovalRequired, Publication
from app.services.calendar.writing import (
    create_event_no_commit,
    record_validated_conflict_notices,
    update_event_no_commit,
)


def validate_request_members(
    session: Session, actor: User, proposal: dict[str, Any]
) -> None:
    for member_id in proposal.get("suggested_member_ids", ()):
        resolve_person(session, actor, person_id=member_id)


def validate_request_source(
    session: Session,
    actor: User,
    *,
    kind: str,
    source_event_id: str | None,
    source_event_version: int | None,
) -> CalendarEvent | None:
    if source_event_id is None:
        return None
    event = get_event_for_household(
        session, household_id=actor.household_id, event_id=source_event_id
    )
    require_event_view(session, event=event, actor=actor)
    if event.version != source_event_version:
        fail(
            "stale_version",
            "Source event changed; reload before submitting the request.",
            409,
            current_version=event.version,
        )
    if kind == "promote_event":
        mine = actor_member(session, actor)
        if event.scope != "personal" or event.created_by_member_id != mine.id:
            fail("not_found", "Event not found.", 404)
    return event


def validate_request_source_for_approval(
    session: Session,
    decision_actor: User,
    *,
    requester_user_id: int,
    requester_member_id: str,
    kind: str,
    source_event_id: str | None,
    source_event_version: int | None,
) -> CalendarEvent | None:
    requester = session.get(User, requester_user_id)
    if (
        requester is None
        or not requester.active
        or requester.household_id != decision_actor.household_id
    ):
        fail("not_found", "Event not found.", 404)
    requester_member = actor_member(session, requester)
    if requester_member.id != requester_member_id:
        fail("not_found", "Event not found.", 404)
    requester_can_view, requester_can_manage = calendar_module_access(
        session, requester
    )
    if not requester_can_view or not requester_can_manage:
        fail("not_found", "Event not found.", 404)
    if requester.role == UserRole.CHILD:
        child = session.get(Child, requester.child_id) if requester.child_id else None
        if (
            child is None
            or not child.active
            or child.household_id != requester.household_id
            or requester_member.child_id != child.id
        ):
            fail("not_found", "Event not found.", 404)
    elif requester_member.user_id != requester.id:
        fail("not_found", "Event not found.", 404)
    event = validate_request_source(
        session,
        requester,
        kind=kind,
        source_event_id=source_event_id,
        source_event_version=source_event_version,
    )
    if event is not None:
        require_event_manage(session, event=event, actor=decision_actor)
    return event


def validate_request_target(
    *,
    source: CalendarEvent | None,
    recurrence_scope: str | None,
    original_occurrence_key: str | None,
) -> None:
    """Reject ambiguous recurrence targets before they can become root writes."""
    if recurrence_scope not in {None, "occurrence", "following", "series"}:
        fail("validation_error", "Recurrence scope is invalid.", 422)
    if source is None:
        if recurrence_scope is not None or original_occurrence_key is not None:
            fail("validation_error", "A recurrence target requires a source event.", 422)
        return
    if original_occurrence_key is not None and recurrence_scope is None:
        fail(
            "validation_error",
            "An original occurrence key requires an explicit recurrence scope.",
            422,
        )
    if source.recurrence_json is not None and recurrence_scope is None:
        fail(
            "validation_error",
            "A recurring source event requires an explicit recurrence scope.",
            422,
        )
    if recurrence_scope in {"occurrence", "following"} and original_occurrence_key is None:
        fail(
            "validation_error",
            "This recurrence scope requires an original occurrence key.",
            422,
        )
    if original_occurrence_key is not None:
        canonical_occurrence_key(source, original_occurrence_key)


def publish_approved_request(
    session: Session,
    *,
    actor: User,
    kind: str,
    recurrence_scope: str | None,
    original_occurrence_key: str | None,
    event_data: dict[str, Any],
    source_event_id: str | None,
    source_expected_version: int | None,
    conflict_token: str | None,
) -> Publication:
    write = EventWrite.model_validate(event_data)
    clean = write.model_dump(mode="json")
    clean.pop("private_notes", None)
    clean["reminder_rules"] = []
    validate_request_members(
        session,
        actor,
        {"suggested_member_ids": audience_member_ids(clean)},
    )
    source: CalendarEvent | None = None
    if kind != "new_event":
        source = get_event_for_household(
            session,
            household_id=actor.household_id,
            event_id=source_event_id or "",
        )
        if source_expected_version is None:
            fail("stale_version", "Source event version is required.", 409)
        if clean.get("organizer_member_id") is None:
            clean["organizer_member_id"] = source.organizer_member_id
    validate_request_target(
        source=source,
        recurrence_scope=recurrence_scope,
        original_occurrence_key=original_occurrence_key,
    )
    occurrence_promotion = kind == "promote_event" and recurrence_scope == "occurrence"
    if kind != "cancel_event" and not occurrence_promotion:
        require_conflict_review(
            session,
            actor=actor,
            event=clean,
            source_event_id=source_event_id,
            source_expected_version=source_expected_version,
            conflict_token=conflict_token,
        )
    if kind == "new_event":
        event = create_event_no_commit(
            session,
            actor=actor,
            data=clean,
            conflict_acknowledgement_token=conflict_token,
            record_alerts=False,
        )
    else:
        assert source is not None and source_expected_version is not None
        event = source
        if kind == "cancel_event":
            event = cancel_event_no_commit(
                session,
                event=event,
                identity=actor,
                expected_version=source_expected_version,
                edit_scope=recurrence_scope or "series",
                original_occurrence_key=original_occurrence_key,
            )
        elif kind == "promote_event" and recurrence_scope == "occurrence":
            event = promote_personal_occurrence_no_commit(
                session,
                source=event,
                actor=actor,
                approved_write=EventWrite.model_validate(clean),
                expected_version=source_expected_version,
                original_occurrence_key=original_occurrence_key,
                conflict_acknowledgement_token=conflict_token,
                review_conflicts=lambda candidate: require_conflict_review(
                    session,
                    actor=actor,
                    event=candidate.model_dump(mode="json"),
                    source_event_id=None,
                    source_expected_version=None,
                    conflict_token=conflict_token,
                ),
            )
        else:
            changes = public_event_changes(clean, clear_unshared=kind == "promote_event")
            if recurrence_scope in {"occurrence", "following"}:
                event = update_with_scope_no_commit(
                    session,
                    event=event,
                    identity=actor,
                    changes=changes,
                    expected_version=source_expected_version,
                    edit_scope=recurrence_scope,
                    original_occurrence_key=original_occurrence_key,
                    conflict_acknowledgement_token=conflict_token,
                )
            else:
                event = update_event_no_commit(
                    session,
                    event=event,
                    actor=actor,
                    data=changes,
                    expected_version=source_expected_version,
                    conflict_acknowledgement_token=conflict_token,
                    record_alerts=False,
                )
    session.flush()
    if kind != "cancel_event":
        record_validated_conflict_notices(
            session,
            actor=actor,
            event=event,
            conflict_acknowledgement_token=conflict_token,
            creating=(
                kind == "new_event"
                or (kind == "promote_event" and recurrence_scope == "occurrence")
            ),
        )
    return Publication(
        event.id,
        pack_event(session, event=event, actor=actor, include_private=False),
        event,
    )


def public_event_changes(event: dict[str, Any], *, clear_unshared: bool) -> EventChanges:
    changes = dict(event)
    changes.pop("private_notes", None)
    changes.pop("reminder_rules", None)
    changes.pop("directions_url", None)
    changes.pop("meeting_url", None)
    if clear_unshared:
        changes.setdefault("place", None)
    return EventChanges.model_validate(changes)


def audience_member_ids(event: dict[str, Any]) -> list[str]:
    values = list(event.get("viewer_member_ids") or ())
    values.extend(
        item.get("member_id")
        for item in event.get("participants") or ()
        if isinstance(item, dict)
    )
    values.extend(
        item.get("driver_member_id")
        for item in event.get("transport_legs") or ()
        if isinstance(item, dict)
    )
    organizer = event.get("organizer_member_id")
    if isinstance(organizer, str):
        values.append(organizer)
    return list(dict.fromkeys(value for value in values if isinstance(value, str)))


def require_conflict_review(
    session: Session,
    *,
    actor: User,
    event: dict[str, Any],
    source_event_id: str | None,
    source_expected_version: int | None,
    conflict_token: str | None,
) -> None:
    if conflict_token is not None:
        return
    request = availability_request_for_event(
        event,
        source_event_id=source_event_id,
        source_expected_version=source_expected_version,
    )
    if request is None:
        return
    preview = calculate_availability(session, actor, request)
    conflicts = preview.get("conflicts") or []
    blockers = [
        item
        for item in conflicts
        if isinstance(item, dict) and item.get("severity") in {"blocking", "unknown"}
    ]
    if blockers:
        raise ConflictApprovalRequired(
            "Review current scheduling conflicts before approval.",
            extra={
                "conflict_token": preview.get("conflict_acknowledgement_token"),
                "conflicts": blockers,
            },
        )


def availability_request_for_event(
    event: dict[str, Any],
    *,
    source_event_id: str | None,
    source_expected_version: int | None,
) -> AvailabilityRequest | None:
    event_time = event["time"]
    zone = ZoneInfo(event_time["timezone"])
    if event_time["all_day"]:
        start_date = date.fromisoformat(event_time["start"])
        end_date = date.fromisoformat(event_time["end"])
        local_start = datetime.combine(start_date, time.min)
        duration = int((end_date - start_date).total_seconds() // 60)
    else:
        local_start = datetime.fromisoformat(event_time["start"])
        local_end = datetime.fromisoformat(event_time["end"])
        start_date = local_start.date()
        duration = int(
            (
                local_end.replace(tzinfo=zone).astimezone(UTC)
                - local_start.replace(tzinfo=zone).astimezone(UTC)
            ).total_seconds()
            // 60
        )
    if duration <= 0 or duration > 10_080:
        return None
    driver_ids = [item["driver_member_id"] for item in event.get("transport_legs") or ()]
    driver_set = set(driver_ids)
    required: list[str] = []
    optional: list[str] = []
    for item in event.get("participants") or ():
        role = item.get("role")
        if role in {"optional", "follower"}:
            optional.append(item["member_id"])
        elif role != "driver" or item["member_id"] not in driver_set:
            required.append(item["member_id"])
    resources = [item["resource_id"] for item in event.get("resource_reservations") or ()]
    resources.extend(
        value for item in event.get("transport_legs") or () for value in item.get("resource_ids", ())
    )
    if not (required or optional or driver_ids or resources):
        return None
    latest = (datetime.combine(start_date, local_start.time()) + timedelta(seconds=1)).time()
    if latest <= local_start.time():
        return None
    horizon = 90 if event.get("recurrence") else 1
    exclude = (
        AvailabilityExclude(
            event_id=source_event_id,
            expected_version=source_expected_version,
        )
        if source_event_id and source_expected_version
        else None
    )
    return AvailabilityRequest(
        required_member_ids=list(dict.fromkeys(required)),
        optional_member_ids=list(dict.fromkeys(optional)),
        resource_ids=list(dict.fromkeys(resources)),
        driver_member_ids=list(dict.fromkeys(driver_ids)),
        duration_minutes=max(5, duration),
        window_start=start_date,
        window_end=start_date + timedelta(days=horizon),
        timezone=event_time["timezone"],
        earliest_local_time=local_start.time(),
        latest_local_time=latest,
        preferred_weekdays=[],
        step_minutes=5,
        buffer_before_minutes=0,
        buffer_after_minutes=0,
        exclude=exclude,
        recurrence=event.get("recurrence"),
        proposed_candidate=AvailabilityProposedCandidate(
            time=event_time,
            busy_mode=event.get("busy_mode", "busy"),
            transport_legs=event.get("transport_legs") or [],
            resource_reservations=event.get("resource_reservations") or [],
        ),
    )
