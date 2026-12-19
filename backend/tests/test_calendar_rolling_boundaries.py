"""Black-box boundaries for rolling Calendar conflict discovery.

These tests deliberately require at least one newly discovered notice.  They
therefore cannot pass when the due pass has no rolling conflict scanner.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app.models.calendar import (
    CalendarEventOccurrenceResponse,
    CalendarEventTransportLeg,
)
from app.models.calendar_alerts import CalendarNotificationLink
from app.models.identity import Household
from app.schemas.calendar import EventWrite
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.calendar.writing import create_event_no_commit

from test_calendar_conflict_notices import (
    _conflict_token,
    _event_payload,
    calendar_session,
)
from test_calendar_rolling_conflicts import (
    _conflicts,
    _create,
    _recurrence,
    _write,
)


APRIL_KEY = "2027-04-05T10:00"
JAN_6_CHICAGO = datetime(2027, 1, 6, 6, 1, tzinfo=UTC)
DST_BEFORE_ROLLOVER = datetime(2027, 1, 6, 5, 59, tzinfo=UTC)
DST_AFTER_ROLLOVER = datetime(2027, 1, 6, 6, 1, tzinfo=UTC)
DST_NEXT_DAY = datetime(2027, 1, 7, 6, 1, tzinfo=UTC)


def _links(session):
    notices = _conflicts(session)
    return notices, {
        notice.id: session.get(CalendarNotificationLink, notice.id)
        for notice in notices
    }


def _local_write(
    members,
    *,
    title: str,
    start: str,
    end: str,
    participant: str = "affected",
    recurrence: dict | None = None,
) -> EventWrite:
    data = _write(
        members,
        title=title,
        start=start,
        end=end,
        participant=participant,
        recurrence=recurrence,
    ).model_dump(mode="json")
    data["time"]["timezone"] = "America/Chicago"
    return EventWrite.model_validate(data)


def test_acknowledged_pair_notifies_again_for_distinct_collision_date_once(
    calendar_session,
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    weekly = _create(
        session,
        parent,
        _write(
            members,
            title="Weekly private routine",
            start="2027-01-04T10:00",
            end="2027-01-04T11:00",
            recurrence=_recurrence(weekdays=["MO"], count=30),
        ),
    )
    session.commit()
    candidate = _event_payload(
        members,
        title="Every thirteen days",
        start="2027-01-04T10:30",
        end="2027-01-04T10:45",
    )
    candidate["recurrence"] = _recurrence(
        frequency="daily", interval=13, count=20
    )
    token = _conflict_token(session, parent, candidate)
    sparse = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(candidate),
        conflict_acknowledgement_token=token,
    )
    session.commit()

    initial = _conflicts(session)
    assert len(initial) == 1
    assert initial[0].user_id == affected_user.id
    initial_ids = {row.id for row in initial}

    run_calendar_due_pass_in_session(session, now=JAN_6_CHICAGO, limit=100)
    notices, links = _links(session)
    assert len(notices) == 2
    assert {row.user_id for row in notices} == {affected_user.id}
    assert sibling_user.id not in {row.user_id for row in notices}
    new_notices = [row for row in notices if row.id not in initial_ids]
    assert len(new_notices) == 1
    new_link = links[new_notices[0].id]
    assert new_link is not None
    assert (new_link.event_id, new_link.original_occurrence_key) in {
        (weekly.id, "2027-04-05T10:00"),
        (sparse.id, "2027-04-05T10:30"),
    }

    run_calendar_due_pass_in_session(session, now=JAN_6_CHICAGO, limit=100)
    assert {row.id for row in _conflicts(session)} == {row.id for row in notices}


def test_household_local_rollover_crosses_dst_horizon_at_local_midnight(
    calendar_session,
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    household = session.get(Household, parent.household_id)
    assert household is not None
    household.timezone = "America/Chicago"
    april_5 = _create(
        session,
        parent,
        _local_write(
            members,
            title="April 5 private appointment",
            start="2027-04-05T23:30",
            end="2027-04-05T23:45",
        ),
    )
    april_6 = _create(
        session,
        parent,
        _local_write(
            members,
            title="April 6 private appointment",
            start="2027-04-06T00:15",
            end="2027-04-06T00:30",
        ),
    )
    weekly = _create(
        session,
        parent,
        _local_write(
            members,
            title="Monday overnight private series",
            start="2027-01-04T23:15",
            end="2027-01-05T00:45",
            recurrence=_recurrence(weekdays=["MO"], count=20),
        ),
    )
    session.commit()

    # Jan 5 23:59 CST: the horizon has not rolled to Jan 6 local yet.
    run_calendar_due_pass_in_session(
        session, now=DST_BEFORE_ROLLOVER, limit=100
    )
    assert _conflicts(session) == []

    # Jan 6 local includes April 5, ending at Apr 6 00:00 CDT (05:00 UTC).
    run_calendar_due_pass_in_session(
        session, now=DST_AFTER_ROLLOVER, limit=100
    )
    notices, links = _links(session)
    assert len(notices) == 1
    assert notices[0].user_id == affected_user.id
    assert notices[0].user_id != sibling_user.id
    first_notice = notices[0]
    first_link = links[first_notice.id]
    assert first_link is not None
    assert first_link.event_id in {april_5.id, weekly.id}
    if first_link.event_id == weekly.id:
        assert first_link.original_occurrence_key == "2027-04-05T23:15"
    first_target = (first_link.event_id, first_link.original_occurrence_key)

    run_calendar_due_pass_in_session(session, now=DST_NEXT_DAY, limit=100)
    next_notices, next_links = _links(session)
    assert len(next_notices) == 2
    assert {row.user_id for row in next_notices} == {affected_user.id}
    assert sibling_user.id not in {row.user_id for row in next_notices}
    assert first_notice.id in {row.id for row in next_notices}
    preserved_link = next_links[first_notice.id]
    assert preserved_link is not None
    assert (
        preserved_link.event_id,
        preserved_link.original_occurrence_key,
    ) == first_target
    new_notices = [row for row in next_notices if row.id != first_notice.id]
    assert len(new_notices) == 1
    second_link = next_links[new_notices[0].id]
    assert second_link is not None
    assert second_link.event_id in {april_6.id, weekly.id}
    if second_link.event_id == weekly.id:
        assert second_link.original_occurrence_key == "2027-04-05T23:15"


@pytest.mark.parametrize(
    ("response", "expected"), (("needs_action", 0), ("going", 1))
)
def test_effective_optional_rsvp_controls_one_occurrence_conflict(
    calendar_session, response: str, expected: int
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    fixed = _create(
        session,
        parent,
        _write(
            members,
            title="Required appointment",
            start="2027-04-05T10:30",
            end="2027-04-05T10:45",
        ),
    )
    optional_data = _write(
        members,
        title="Optional weekly series",
        start="2027-01-04T10:00",
        end="2027-01-04T11:00",
        recurrence=_recurrence(weekdays=["MO"], count=20),
    ).model_dump(mode="json")
    optional_data["participants"][0]["role"] = "optional"
    optional = _create(
        session, parent, EventWrite.model_validate(optional_data)
    )
    session.add(
        CalendarEventOccurrenceResponse(
            event_id=optional.id,
            member_id=members["affected"].id,
            household_id=optional.household_id,
            original_occurrence_key=APRIL_KEY,
            response=response,
            responded_at=datetime(2027, 1, 5, tzinfo=UTC),
        )
    )
    session.commit()

    run_calendar_due_pass_in_session(session, now=JAN_6_CHICAGO, limit=100)
    notices = _conflicts(session)
    assert len(notices) == expected
    assert all(row.user_id == affected_user.id for row in notices)
    assert sibling_user.id not in {row.user_id for row in notices}
    assert fixed.id != optional.id


def test_driver_leg_only_collision_uses_leg_bounds_and_preserves_privacy(
    calendar_session,
) -> None:
    session, parent, affected_user, sibling_user, members = calendar_session
    during_leg = _create(
        session,
        parent,
        _write(
            members,
            title="Private driver appointment",
            start="2027-04-05T09:40",
            end="2027-04-05T09:50",
            participant="parent",
        ),
    )
    outside_leg = _create(
        session,
        parent,
        _write(
            members,
            title="Earlier driver appointment",
            start="2027-04-05T09:00",
            end="2027-04-05T09:20",
            participant="parent",
        ),
    )
    after_leg = _create(
        session,
        parent,
        _write(
            members,
            title="Later driver appointment",
            start="2027-04-05T10:20",
            end="2027-04-05T10:35",
            participant="parent",
        ),
    )
    driven = _create(
        session,
        parent,
        _write(
            members,
            title="Child appointment",
            start="2027-01-04T10:00",
            end="2027-01-04T11:00",
            recurrence=_recurrence(weekdays=["MO"], count=20),
        ),
    )
    session.add(
        CalendarEventTransportLeg(
            event_id=driven.id,
            household_id=driven.household_id,
            driver_member_id=members["parent"].id,
            kind="dropoff",
            start_local="2027-01-04T09:30",
            end_local="2027-01-04T10:00",
            timezone="UTC",
            resource_ids_json="[]",
        )
    )
    session.commit()

    run_calendar_due_pass_in_session(session, now=JAN_6_CHICAGO, limit=100)
    notices, links = _links(session)
    assert len(notices) == 1
    assert notices[0].user_id == parent.id
    assert notices[0].user_id not in {affected_user.id, sibling_user.id}
    link = links[notices[0].id]
    assert link is not None
    assert link.event_id in {driven.id, during_leg.id}
    assert link.event_id not in {outside_leg.id, after_leg.id}
    assert all(
        value not in notices[0].title + notices[0].body
        for value in (
            driven.title,
            during_leg.title,
            outside_leg.title,
            after_leg.title,
        )
    )
