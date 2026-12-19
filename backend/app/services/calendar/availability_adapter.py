from __future__ import annotations

from datetime import UTC, datetime, time, timedelta

from app.services.calendar.availability_adapter_support import (
    resolved_or_next, value,
)
from app.services.calendar.availability_adapter_effective import (
    load_effective_busy_projection,
)
from app.services.calendar.availability_core import (
    AvailabilitySearch, CandidateInterval, Coverage,
    classify_conflicts, interval_overlap, suggest_times,
)
from app.services.calendar.availability_recurrence import (
    candidate_series_revision, classify_recurring_conflicts,
    expand_candidate_recurrence, suggest_recurring_times,
)
from app.services.calendar.availability_tokens import build_conflict_token
from app.services.calendar.availability_exact import (
    classify_exact_candidates, interval_source_ids, pack_alternatives,
    pack_availability_response, prepare_exact_candidates, validate_exclude,
)


def calculate_availability(session: object, actor: object, payload: object) -> dict[str, object]:
    """Resolve a permission-scoped availability preview from Calendar core rows.

    This is deliberately a bounded, household-scoped data path rather than a call to
    the public range endpoint. It never serializes event titles or source identities.
    """

    from sqlalchemy import select

    from app.models.calendar import CalendarResource
    from app.models.enums import UserRole
    from app.services.calendar.access import actor_member, fail, resolve_person
    from app.services.calendar.schedule import get_zone

    required_ids = tuple(value(payload, "required_member_ids", ()) or ())
    optional_ids = tuple(value(payload, "optional_member_ids", ()) or ())
    driver_ids = tuple(value(payload, "driver_member_ids", ()) or ())
    resource_ids = tuple(value(payload, "resource_ids", ()) or ())
    all_member_ids = required_ids + optional_ids + driver_ids
    effective_required_ids = tuple(dict.fromkeys(required_ids + driver_ids))
    effective_optional_ids = tuple(
        member_id for member_id in optional_ids if member_id not in set(driver_ids)
    )
    mine = actor_member(session, actor)
    for member_id in all_member_ids:
        resolve_person(session, actor, person_id=member_id)
    if value(actor, "role") == UserRole.CHILD:
        if required_ids != (mine.id,) or optional_ids or driver_ids or resource_ids:
            fail("forbidden", "Children can check only their own availability.", 403)

    resources = list(
        session.scalars(
            select(CalendarResource).where(
                CalendarResource.household_id == value(actor, "household_id"),
                CalendarResource.id.in_(resource_ids or ("",)),
                CalendarResource.active.is_(True),
            )
        )
    )
    if len(resources) != len(resource_ids):
        fail("not_found", "Calendar resource not found.", 404)

    zone = str(value(payload, "timezone"))
    get_zone(zone)
    window_start_date = value(payload, "window_start")
    window_end_date = value(payload, "window_end")
    window_start = resolved_or_next(datetime.combine(window_start_date, time.min), zone).astimezone(UTC)
    window_end = resolved_or_next(datetime.combine(window_end_date, time.min), zone).astimezone(UTC)
    duration = timedelta(minutes=int(value(payload, "duration_minutes")))
    buffer_before = timedelta(minutes=int(value(payload, "buffer_before_minutes", 0)))
    buffer_after = timedelta(minutes=int(value(payload, "buffer_after_minutes", 0)))

    exclude_id = validate_exclude(session, actor, value(payload, "exclude"))

    exact_candidates, inspection_start, inspection_end = prepare_exact_candidates(
        payload,
        exclude_event_id=exclude_id,
        required_ids=required_ids,
        optional_ids=optional_ids,
        window_start=window_start,
        window_end=window_end,
        fail=fail,
    )

    # Resource reservations and transport legs may intentionally sit outside the
    # event body. Discover their source events once, then keep the main event load
    # bounded and batched instead of issuing a query per proposed interval.
    related_interval_ids = interval_source_ids(
        session,
        household_id=int(value(actor, "household_id")),
        member_ids=all_member_ids,
        resource_ids=resource_ids,
    )

    effective = load_effective_busy_projection(
        session,
        household_id=int(value(actor, "household_id")),
        actor_member_id=mine.id,
        requested_member_ids=all_member_ids,
        requested_resource_ids=resource_ids,
        inspection_start=inspection_start,
        inspection_end=inspection_end,
        buffer_before=buffer_before,
        buffer_after=buffer_after,
        related_interval_ids=related_interval_ids,
        exclude_event_id=exclude_id,
    )
    busy = effective.busy
    complete = effective.complete
    occurrence_count = effective.occurrence_count
    source_revisions = effective.source_revisions

    first_local = datetime.combine(window_start_date, value(payload, "earliest_local_time"))
    first_start = resolved_or_next(first_local, zone).astimezone(UTC)
    candidate = CandidateInterval(
        first_start,
        first_start + duration,
        effective_required_ids,
        effective_optional_ids,
        resource_ids,
        exclude_id,
        buffer_before,
        buffer_after,
    )
    weekday_map = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}
    search = AvailabilitySearch(
        window_start=window_start,
        window_end=window_end,
        duration=duration,
        zone=zone,
        required_subject_ids=effective_required_ids,
        optional_subject_ids=effective_optional_ids,
        resource_ids=resource_ids,
        earliest_local=value(payload, "earliest_local_time"),
        latest_local=value(payload, "latest_local_time"),
        preferred_weekdays=tuple(weekday_map[item] for item in (value(payload, "preferred_weekdays", ()) or ())),
        step=timedelta(minutes=int(value(payload, "step_minutes"))),
        max_results=3,
        buffer_before=buffer_before,
        buffer_after=buffer_after,
    )
    recurrence = value(payload, "recurrence")
    if exact_candidates is not None:
        candidate_series = exact_candidates
        conflicts, suggestions, checked_occurrence_count, revision = (
            classify_exact_candidates(
                candidate_series,
                busy=busy,
                complete=complete,
                search=search,
                recurrence=recurrence,
            )
        )
        if revision is not None:
            series_key, series_count = revision
            source_revisions[series_key] = series_count
    elif recurrence is not None:
        candidate_series = expand_candidate_recurrence(first_start, search, recurrence)
        conflicts = classify_recurring_conflicts(candidate_series, busy, complete=complete)
        suggestions = suggest_recurring_times(search, busy, recurrence) if complete else []
        checked_occurrence_count = len(candidate_series)
        series_key, series_count = candidate_series_revision(candidate_series)
        source_revisions[series_key] = series_count
    else:
        candidate_series = (candidate,)
        conflicts = classify_conflicts(
            candidate,
            busy,
            coverage=Coverage(candidate.end if complete else candidate.start, complete),
        )
        suggestions = suggest_times(search, busy) if complete else []
        checked_occurrence_count = 1
    for busy_interval in busy:
        if conflicts is not None and busy_interval.source_id is not None and any(
            interval_overlap(candidate_item, busy_interval) is not None
            for candidate_item in candidate_series
        ):
            source_revisions[busy_interval.source_id] = busy_interval.source_revision
    alternatives = pack_alternatives(
        suggestions,
        search=search,
        recurrence=recurrence,
        busy=busy,
        zone=zone,
        resource_ids=resource_ids,
        buffer_before=buffer_before,
        buffer_after=buffer_after,
    )
    from app.config import get_settings

    token = (
        build_conflict_token(
            candidate_series,
            conflicts,
            source_revisions=source_revisions,
            checked_through=conflicts.checked_through,
            actor_id=int(value(actor, "id")),
            secret=get_settings().secret_key,
        )
        if conflicts is not None
        else None
    )
    return pack_availability_response(
        conflicts,
        alternatives=alternatives,
        zone=zone,
        resource_ids=resource_ids,
        window_start=window_start_date,
        window_end=window_end_date,
        complete=complete,
        occurrence_count=checked_occurrence_count,
        token=token,
    )

__all__ = ["calculate_availability"]
