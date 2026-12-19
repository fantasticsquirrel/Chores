from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from typing import Any, Mapping, Sequence

from app.services.calendar.availability_core import (
    AvailabilityChangedError, AvailabilityRecheck, AvailabilityResult, BusyInterval,
    CandidateInterval, ConflictSeverity, Coverage, classify_conflicts, interval_overlap,
)
from app.services.calendar.availability_recurrence import candidate_series_revision, classify_recurring_conflicts
from app.services.calendar.availability_exact import stored_resource_busy_intervals
from app.services.calendar.availability_adapter_effective import (
    load_effective_busy_projection,
)
from app.services.calendar.schedule import ScheduleError, ScheduleLimitError


def _dt(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="seconds")


def build_conflict_token(
    request: CandidateInterval | Sequence[CandidateInterval],
    conflicts: AvailabilityResult,
    *,
    source_revisions: Mapping[str, int],
    checked_through: datetime,
    actor_id: int | None = None,
    issued_at: datetime | None = None,
    secret: str | None = None,
) -> str:
    candidates = (
        (request,) if isinstance(request, CandidateInterval) else tuple(request)
    )
    if not candidates:
        raise ScheduleError("Availability token requires at least one candidate.")
    payload = {
        "candidates": [
            {
                "start": _dt(item.start), "end": _dt(item.end),
                "required": sorted(item.required_subject_ids),
                "optional": sorted(item.optional_subject_ids),
                "resources": sorted(item.resource_ids),
                "exclude_event_id": item.exclude_event_id,
                "buffer_before": int(item.buffer_before.total_seconds()),
                "buffer_after": int(item.buffer_after.total_seconds()),
            }
            for item in candidates
        ],
        "conflicts": [
            {
                "subject": item.subject_id, "severity": item.severity.value,
                "start": _dt(item.overlap_start), "end": _dt(item.overlap_end),
                "reason": item.reason,
            }
            for item in conflicts.conflicts
        ],
        "complete": conflicts.complete,
        "checked_through": _dt(checked_through),
        "source_revisions": sorted((str(key), int(value)) for key, value in source_revisions.items()),
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    digest = hashlib.sha256(encoded).hexdigest()
    if secret is None or actor_id is None:
        return digest
    issued = int((issued_at or datetime.now(UTC)).timestamp())
    signed = f"{issued}:{actor_id}:{digest}".encode()
    signature = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return f"v1.{issued}.{digest}.{signature}"


def recheck_availability(
    request: CandidateInterval | Sequence[CandidateInterval],
    conflicts: AvailabilityResult,
    *,
    expected_conflict_token: str,
    source_revisions: Mapping[str, int],
    checked_through: datetime,
    actor_id: int | None = None,
    secret: str | None = None,
    now: datetime | None = None,
    max_age: timedelta = timedelta(minutes=5),
) -> AvailabilityRecheck:
    issued_at: datetime | None = None
    if secret is not None or actor_id is not None:
        if secret is None or actor_id is None:
            raise AvailabilityChangedError("Availability token scope is invalid.")
        try:
            version, issued_raw, _digest, _signature = expected_conflict_token.split(".", 3)
            issued = int(issued_raw)
        except (AttributeError, TypeError, ValueError) as exc:
            raise AvailabilityChangedError("Availability token is invalid.") from exc
        current_time = (now or datetime.now(UTC)).astimezone(UTC)
        issued_at = datetime.fromtimestamp(issued, UTC)
        age = current_time - issued_at
        if version != "v1" or age < -timedelta(seconds=30) or age > max_age:
            raise AvailabilityChangedError("Availability token expired; preview again.")
    current = build_conflict_token(
        request,
        conflicts,
        source_revisions=source_revisions,
        checked_through=checked_through,
        actor_id=actor_id,
        issued_at=issued_at,
        secret=secret,
    )
    if not hmac.compare_digest(current, expected_conflict_token):
        raise AvailabilityChangedError("Availability changed; review conflicts again.")
    return AvailabilityRecheck(current, conflicts)


def _effective_projection_for_write(
    session: object,
    actor: object,
    candidates: Sequence[CandidateInterval],
    *,
    member_ids: Sequence[str],
    resource_ids: Sequence[str],
    exclude_event_id: str | None,
    occurrence_fetcher: object,
):
    """Use the preview projection only for the real authorized read path."""

    if (
        getattr(occurrence_fetcher, "__module__", None)
        != "app.services.calendar.read"
        or getattr(occurrence_fetcher, "__name__", None)
        != "fetch_internal_occurrences"
        or not hasattr(session, "scalars")
        or value(actor, "household_id") is None
    ):
        return None
    from app.services.calendar.access import actor_member
    from app.services.calendar.availability_exact import interval_source_ids

    household_id = int(value(actor, "household_id"))
    return load_effective_busy_projection(
        session,
        household_id=household_id,
        actor_member_id=actor_member(session, actor).id,
        requested_member_ids=member_ids,
        requested_resource_ids=resource_ids,
        inspection_start=min(item.start for item in candidates),
        inspection_end=max(item.end for item in candidates),
        buffer_before=max(item.buffer_before for item in candidates),
        buffer_after=max(item.buffer_after for item in candidates),
        related_interval_ids=interval_source_ids(
            session,
            household_id=household_id,
            member_ids=member_ids,
            resource_ids=resource_ids,
        ),
        exclude_event_id=exclude_event_id,
    )


def recheck_for_write(
    session: object,
    actor: object,
    candidate: CandidateInterval | Sequence[CandidateInterval],
    *,
    expected_conflict_token: str | None,
    allow_overlap: bool = False,
    occurrence_fetcher=None,
    fetch_exclude_event_id: str | None = None,
    allow_missing_preview: bool = False,
) -> AvailabilityRecheck:
    """Reauthorize and re-evaluate a write immediately before its outer commit.

    The caller remains responsible for authorizing overlap acknowledgement. A token
    never overrides incomplete coverage, invalid scope, or permission failures.
    """

    from app.services.calendar.schedule import ScheduleConflictError
    from app.config import get_settings

    if occurrence_fetcher is None:
        from app.services.calendar.read import fetch_internal_occurrences

        occurrence_fetcher = fetch_internal_occurrences
    candidates = (candidate,) if isinstance(candidate, CandidateInterval) else tuple(candidate)
    if not candidates:
        raise ScheduleError("Availability recheck requires at least one occurrence.")
    primary = candidates[0]
    all_required = tuple(
        dict.fromkeys(
            subject
            for item in candidates
            for subject in item.required_subject_ids
        )
    )
    all_optional = tuple(
        subject
        for subject in dict.fromkeys(
            subject
            for item in candidates
            for subject in item.optional_subject_ids
        )
        if subject not in set(all_required)
    )
    all_resources = tuple(
        dict.fromkeys(
            resource for item in candidates for resource in item.resource_ids
        )
    )
    page = occurrence_fetcher(
        session,
        actor,
        # Stored transport/resource intervals may sit just outside their event
        # body. Expand the source-occurrence fetch once, then classify only exact
        # candidate overlaps below.
        start_utc=min(item.start - item.buffer_before for item in candidates)
        - timedelta(days=1),
        end_utc=max(item.end + item.buffer_after for item in candidates)
        + timedelta(days=1),
        member_ids=all_required + all_optional,
        resource_ids=all_resources,
        exclude_event_id=(
            fetch_exclude_event_id
            if fetch_exclude_event_id is not None
            else primary.exclude_event_id
        ),
        limit=2001,
    )
    rows = tuple(value(page, "items", page) or ())
    projection = _effective_projection_for_write(
        session,
        actor,
        candidates,
        member_ids=all_required + all_optional,
        resource_ids=all_resources,
        exclude_event_id=(
            fetch_exclude_event_id
            if fetch_exclude_event_id is not None
            else primary.exclude_event_id
        ),
        occurrence_fetcher=occurrence_fetcher,
    )
    complete = (
        projection.complete
        if projection is not None
        else bool(value(page, "complete", True))
    )
    checked_through = (
        candidates[-1].end
        if complete
        else (
            primary.start
            if projection is not None
            else value(page, "checked_through", primary.start)
        )
    )
    busy: list[BusyInterval] = list(projection.busy) if projection is not None else []
    revisions: dict[str, int] = (
        dict(projection.source_revisions) if projection is not None else {}
    )
    if projection is None:
        for row in rows:
            source_id = str(value(row, "event_id"))
            transport_only = ":transport:" in str(
                value(row, "original_occurrence_key", "")
            )
            for subject_id in tuple(value(row, "person_ids", ()) or ()):
                if subject_id in all_required + all_optional:
                    busy.append(
                        BusyInterval(
                            value(row, "start_utc", value(row, "starts_at")),
                            value(row, "end_utc", value(row, "ends_at")),
                            subject_id,
                            ConflictSeverity.BLOCKING,
                            detail=value(row, "title"),
                            reveal_details=bool(value(row, "can_reveal", False)),
                            share_busy=bool(value(row, "share_busy", True)),
                            source_id=source_id,
                            source_revision=int(value(row, "revision", 0)),
                            reason="travel" if transport_only else "busy",
                        )
                    )
            for resource_id in tuple(value(row, "resource_ids", ()) or ()):
                if transport_only and resource_id in all_resources:
                    busy.append(
                        BusyInterval(
                            value(row, "start_utc", value(row, "starts_at")),
                            value(row, "end_utc", value(row, "ends_at")),
                            resource_id,
                            ConflictSeverity.BLOCKING,
                            reveal_details=False,
                            source_id=source_id,
                            source_revision=int(value(row, "revision", 0)),
                            reason="travel",
                            subject_kind="resource",
                        )
                    )
        household_id = value(actor, "household_id")
        if all_resources and household_id is not None and hasattr(session, "scalars"):
            busy.extend(
                stored_resource_busy_intervals(
                    session,
                    rows,
                    household_id=int(household_id),
                    resource_ids=all_resources,
                )
            )
    for busy_interval in busy:
        if busy_interval.source_id is not None and any(
            interval_overlap(candidate_item, busy_interval) is not None
            for candidate_item in candidates
        ):
            revisions[busy_interval.source_id] = busy_interval.source_revision
    if projection is None:
        revisions.update(
            relevant_recurring_source_revisions(
                session,
                actor,
                member_ids=all_required + all_optional,
                resource_ids=all_resources,
                exclude_event_id=(
                    fetch_exclude_event_id
                    if fetch_exclude_event_id is not None
                    else primary.exclude_event_id
                ),
            )
        )
    if len(candidates) > 1:
        result = classify_recurring_conflicts(candidates, busy, complete=complete)
        series_key, series_count = candidate_series_revision(candidates)
        revisions[series_key] = series_count
        checked_through = result.checked_through
    else:
        result = classify_conflicts(
            primary,
            busy,
            coverage=Coverage(checked_through, complete),
        )
    if expected_conflict_token is None:
        if allow_missing_preview:
            actor_id = value(actor, "id")
            return AvailabilityRecheck(
                build_conflict_token(
                    candidates,
                    result,
                    source_revisions=revisions,
                    checked_through=checked_through,
                    actor_id=int(actor_id) if actor_id is not None else None,
                    secret=(
                        get_settings().secret_key if actor_id is not None else None
                    ),
                ),
                result,
            )
        raise AvailabilityChangedError("Availability must be previewed again before saving.")
    checked = recheck_availability(
        candidates,
        result,
        expected_conflict_token=expected_conflict_token,
        source_revisions=revisions,
        checked_through=checked_through,
        actor_id=int(value(actor, "id")) if value(actor, "id") is not None else None,
        secret=get_settings().secret_key if value(actor, "id") is not None else None,
    )
    if not result.complete or any(item.severity is ConflictSeverity.UNKNOWN for item in result.conflicts):
        raise ScheduleConflictError("Incomplete or unknown availability cannot be overridden.")
    if not allow_overlap and any(item.severity is ConflictSeverity.BLOCKING for item in result.conflicts):
        raise ScheduleConflictError("A blocking conflict requires authorized acknowledgement.")
    return checked


def relevant_recurring_source_revisions(
    session: object,
    actor: object,
    *,
    member_ids: Sequence[str],
    resource_ids: Sequence[str],
    exclude_event_id: str | None,
) -> dict[str, int]:
    """Return recurring source revisions even when the horizon expands to no rows."""

    if not hasattr(session, "scalars") or value(actor, "household_id") is None:
        return {}
    from sqlalchemy import select

    from app.models.calendar import (
        CalendarEvent,
        CalendarEventParticipant,
        CalendarEventResource,
        CalendarEventTransportLeg,
    )

    household_id = int(value(actor, "household_id"))
    statement = select(CalendarEvent).where(
        CalendarEvent.household_id == household_id,
        CalendarEvent.recurrence_json.is_not(None),
        CalendarEvent.status.in_(("confirmed", "tentative")),
        CalendarEvent.busy_mode != "free",
        CalendarEvent.deleted_at.is_(None),
    )
    if exclude_event_id is not None:
        statement = statement.where(CalendarEvent.id != exclude_event_id)
    events = list(session.scalars(statement.limit(2001)))
    if len(events) > 2000:
        raise ScheduleLimitError("Recurring availability source limit exceeded.")
    event_ids = tuple(event.id for event in events)
    wanted_members = set(member_ids)
    wanted_resources = set(resource_ids)
    matching_ids = set(
        session.scalars(
            select(CalendarEventParticipant.event_id).where(
                CalendarEventParticipant.household_id == household_id,
                CalendarEventParticipant.event_id.in_(event_ids or ("",)),
                CalendarEventParticipant.member_id.in_(tuple(wanted_members) or ("",)),
            )
        )
    )
    matching_ids.update(
        session.scalars(
            select(CalendarEventResource.event_id).where(
                CalendarEventResource.household_id == household_id,
                CalendarEventResource.event_id.in_(event_ids or ("",)),
                CalendarEventResource.resource_id.in_(tuple(wanted_resources) or ("",)),
            )
        )
    )
    for leg in session.scalars(
        select(CalendarEventTransportLeg).where(
            CalendarEventTransportLeg.household_id == household_id,
            CalendarEventTransportLeg.event_id.in_(event_ids or ("",)),
        )
    ):
        try:
            leg_resources = set(json.loads(leg.resource_ids_json))
        except (TypeError, ValueError, json.JSONDecodeError):
            raise ScheduleError("Stored transport resources are invalid.") from None
        if leg.driver_member_id in wanted_members or leg_resources & wanted_resources:
            matching_ids.add(leg.event_id)
    return {event.id: event.version for event in events if event.id in matching_ids}


def value(source: object, name: str, default: Any = None) -> Any:
    if isinstance(source, Mapping):
        return source.get(name, default)
    return getattr(source, name, default)


def candidate_and_busy_from_core(event: object, rows: Sequence[object]) -> tuple[CandidateInterval, list[BusyInterval]]:
    participants = value(event, "participants", ()) or ()
    required: list[str] = []
    optional: list[str] = []
    for participant in participants:
        person_id = value(participant, "person_id")
        if not isinstance(person_id, str):
            continue
        role = str(value(participant, "role", "REQUIRED")).upper()
        (optional if role.endswith("OPTIONAL") else required).append(person_id)
    resources = tuple(
        resource_id for item in (value(event, "resources", ()) or ())
        if isinstance((resource_id := value(item, "resource_id")), str)
    )
    candidate = CandidateInterval(
        value(event, "starts_at"), value(event, "ends_at"), tuple(required), tuple(optional), resources,
        value(event, "id"),
    )
    busy: list[BusyInterval] = []
    for row in rows:
        row_start = value(row, "start_utc", value(row, "starts_at"))
        row_end = value(row, "end_utc", value(row, "ends_at"))
        subject_ids = tuple(value(row, "person_ids", ()) or ()) + tuple(value(row, "resource_ids", ()) or ())
        for subject_id in subject_ids:
            if not isinstance(subject_id, str):
                continue
            busy.append(BusyInterval(
                row_start, row_end, subject_id, ConflictSeverity.BLOCKING,
                buffer_before=value(row, "buffer_before", timedelta(0)),
                buffer_after=value(row, "buffer_after", timedelta(0)),
                detail=value(row, "title"),
                reveal_details=bool(value(row, "can_reveal", False)),
                share_busy=bool(value(row, "share_busy", True)),
                source_id=value(row, "event_id") if bool(value(row, "can_reveal", False)) else None,
                source_revision=int(value(row, "revision", 0)),
            ))
    return candidate, busy



__all__ = ["AvailabilityChangedError", "AvailabilityRecheck", "build_conflict_token", "candidate_and_busy_from_core", "recheck_availability", "recheck_for_write", "relevant_recurring_source_revisions"]
