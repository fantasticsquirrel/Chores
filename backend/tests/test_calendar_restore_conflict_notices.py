from __future__ import annotations

import pytest
from sqlalchemy import select

from app.models.calendar import CalendarEvent
from app.models.calendar_alerts import CalendarNotificationLink
from app.models.calendar_conflict_scan import CalendarConflictWitness
from app.models.notifications import Notification
from app.schemas.calendar import EventWrite
from app.services.calendar.access import CalendarError
from app.services.calendar.alert_authorization import (
    calendar_notification_delivery_authorized,
)
from app.services.calendar.conflict_notices import record_conflict_notices
from app.services.calendar.scoped_trash import (
    delete_scoped_no_commit,
    restore_record_no_commit,
    scoped_record_for_event,
)
from app.services.calendar.writing import create_event_no_commit
from test_calendar_conflict_notices import (
    _event_payload,
    calendar_session,
)


SPLIT_KEY = "2027-01-16T10:00"
LATER_TAIL_KEY = "2027-01-18T10:00"


def _recurring_payload(members, *, title: str, count: int = 5) -> dict:
    payload = _event_payload(
        members,
        title=title,
        start="2027-01-15T10:00",
        end="2027-01-15T11:00",
    )
    payload["recurrence"] = {
        "frequency": "daily",
        "end": {"kind": "after_count", "count": count},
    }
    return payload


def _restore_token(
    session,
    *,
    tombstone_id: str,
    actor,
    scope: str,
) -> str:
    tombstone = session.get(CalendarEvent, tombstone_id)
    assert tombstone is not None
    with pytest.raises(CalendarError) as missing:
        restore_record_no_commit(
            session,
            record=scoped_record_for_event(session, event=tombstone),
            identity=actor,
            expected_version=tombstone.version,
            edit_scope=scope,
            original_occurrence_key=SPLIT_KEY,
            conflict_acknowledgement_token=None,
        )
    assert missing.value.code == "conflict_ack_required"
    return str(missing.value.extra["conflict_token"])


@pytest.mark.parametrize("scope", ["occurrence", "following"])
def test_scoped_restore_conflict_targets_the_effective_recurrence_root(
    calendar_session, scope: str
) -> None:
    session, parent, affected_user, _, members = calendar_session
    root = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _recurring_payload(members, title=f"Restorable {scope}")
        ),
    )
    session.commit()
    root_id = root.id
    deleted = delete_scoped_no_commit(
        session,
        event=root,
        identity=parent,
        expected_version=root.version,
        edit_scope=scope,
        original_occurrence_key=SPLIT_KEY,
    )
    session.commit()
    tombstone_id = deleted.event.id
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            _event_payload(
                members,
                title="Private split-day commitment",
                start="2027-01-16T10:15",
                end="2027-01-16T10:45",
            )
        ),
    )
    session.commit()

    token = _restore_token(
        session,
        tombstone_id=tombstone_id,
        actor=parent,
        scope=scope,
    )
    session.rollback()
    tombstone = session.get(CalendarEvent, tombstone_id)
    assert tombstone is not None and tombstone.deleted_at is not None

    restore_record_no_commit(
        session,
        record=scoped_record_for_event(session, event=tombstone),
        identity=parent,
        expected_version=tombstone.version,
        edit_scope=scope,
        original_occurrence_key=SPLIT_KEY,
        conflict_acknowledgement_token=token,
    )
    session.commit()

    expected_root_id = root_id if scope == "occurrence" else tombstone_id
    conflicts = list(
        session.scalars(
            select(Notification)
            .join(
                CalendarNotificationLink,
                CalendarNotificationLink.notification_id == Notification.id,
            )
            .where(
                Notification.category == "calendar_conflict",
                CalendarNotificationLink.event_id == expected_root_id,
            )
        )
    )
    assert [(row.user_id, row.body) for row in conflicts] == [
        (
            affected_user.id,
            "A calendar item overlaps another item on your schedule.",
        )
    ]
    link = session.get(CalendarNotificationLink, conflicts[0].id)
    assert link is not None
    assert (link.event_id, link.original_occurrence_key) == (
        expected_root_id,
        SPLIT_KEY,
    )
    witness = session.scalar(
        select(CalendarConflictWitness).where(
            CalendarConflictWitness.notification_id == conflicts[0].id
        )
    )
    assert witness is not None
    assert (expected_root_id, SPLIT_KEY) in {
        (witness.left_event_id, witness.left_occurrence_key),
        (witness.right_event_id, witness.right_occurrence_key),
    }
    assert calendar_notification_delivery_authorized(
        session,
        notification=conflicts[0],
        user=affected_user,
        channel="in_app",
    )


def test_following_restore_discovers_later_tail_conflict_once_for_actor_and_child(
    calendar_session,
) -> None:
    session, parent, affected_user, _, members = calendar_session
    recurring = _recurring_payload(members, title="Restorable family routine")
    recurring["viewer_member_ids"].append(members["parent"].id)
    recurring["participants"].append(
        {"member_id": members["parent"].id, "role": "required"}
    )
    root = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(recurring),
    )
    session.commit()
    deleted = delete_scoped_no_commit(
        session,
        event=root,
        identity=parent,
        expected_version=root.version,
        edit_scope="following",
        original_occurrence_key=SPLIT_KEY,
    )
    session.commit()
    tail_id = deleted.event.id

    later_busy = _event_payload(
        members,
        title="Private later commitment",
        start="2027-01-18T10:15",
        end="2027-01-18T10:45",
    )
    later_busy["viewer_member_ids"].append(members["parent"].id)
    later_busy["participants"].append(
        {"member_id": members["parent"].id, "role": "required"}
    )
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(later_busy),
    )
    session.commit()

    token = _restore_token(
        session,
        tombstone_id=tail_id,
        actor=parent,
        scope="following",
    )
    assert session.get(CalendarEvent, tail_id).deleted_at is not None
    assert not list(
        session.scalars(
            select(Notification).where(
                Notification.category == "calendar_conflict"
            )
        )
    )
    session.rollback()
    tail = session.get(CalendarEvent, tail_id)
    assert tail is not None and tail.deleted_at is not None

    restore_record_no_commit(
        session,
        record=scoped_record_for_event(session, event=tail),
        identity=parent,
        expected_version=tail.version,
        edit_scope="following",
        original_occurrence_key=SPLIT_KEY,
        conflict_acknowledgement_token=token,
    )
    session.commit()

    conflicts = list(
        session.scalars(
            select(Notification)
            .join(
                CalendarNotificationLink,
                CalendarNotificationLink.notification_id == Notification.id,
            )
            .where(
                Notification.category == "calendar_conflict",
                CalendarNotificationLink.event_id == tail_id,
            )
            .order_by(Notification.user_id)
        )
    )
    assert [row.user_id for row in conflicts] == [parent.id, affected_user.id]
    assert all(
        row.body == "A calendar item overlaps another item on your schedule."
        and "Private later commitment" not in row.title + row.body
        for row in conflicts
    )
    for notification, user in (
        (conflicts[0], parent),
        (conflicts[1], affected_user),
    ):
        link = session.get(CalendarNotificationLink, notification.id)
        assert link is not None
        assert (link.event_id, link.original_occurrence_key) == (
            tail_id,
            LATER_TAIL_KEY,
        )
        witness = session.scalar(
            select(CalendarConflictWitness).where(
                CalendarConflictWitness.notification_id == notification.id
            )
        )
        assert witness is not None
        assert (tail_id, LATER_TAIL_KEY) in {
            (witness.left_event_id, witness.left_occurrence_key),
            (witness.right_event_id, witness.right_occurrence_key),
        }
        assert calendar_notification_delivery_authorized(
            session,
            notification=notification,
            user=user,
            channel="in_app",
        )

    assert record_conflict_notices(
        session,
        actor=parent,
        root_event=tail,
        affected_member_ids=(members["parent"].id, members["affected"].id),
        generic_change_kind="restored",
    ) == 0
    assert not list(
        session.scalars(
            select(Notification)
            .join(
                CalendarNotificationLink,
                CalendarNotificationLink.notification_id == Notification.id,
            )
            .where(
                Notification.category == "calendar_change",
                CalendarNotificationLink.event_id == tail_id,
            )
        )
    )
    assert {
        row.id
        for row in session.scalars(
            select(Notification)
            .where(Notification.category == "calendar_conflict")
        )
    } == {row.id for row in conflicts}
