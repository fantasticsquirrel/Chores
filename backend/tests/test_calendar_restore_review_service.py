from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.models.calendar import CalendarEvent
from app.models.notifications import Notification
from app.schemas.calendar import EventWrite
from app.services.calendar.access import CalendarError
from app.services.calendar.availability_core import CandidateInterval
from app.services.calendar.availability_tokens import recheck_for_write
from app.services.calendar.scoped_trash import (
    delete_scoped_no_commit,
    restore_record_no_commit,
    scoped_record_for_event,
)
from app.services.calendar.writing import (
    create_event_no_commit,
    delete_event_no_commit,
    restore_event_no_commit,
)
from test_calendar_conflict_notices import (
    _event_payload as conflict_event_payload,
    calendar_session,
)


def test_missing_preview_recheck_returns_current_actor_bound_token(monkeypatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("SECRET_KEY", "r" * 32)
    get_settings.cache_clear()
    start = datetime(2027, 1, 15, 10, tzinfo=UTC)
    candidate = CandidateInterval(
        start,
        start + timedelta(hours=1),
        required_subject_ids=("member-1",),
        exclude_event_id="restore-target",
    )
    conflict = SimpleNamespace(
        event_id="busy-source",
        original_occurrence_key="2027-01-15T10:00",
        start_utc=start + timedelta(minutes=15),
        end_utc=start + timedelta(minutes=45),
        person_ids=("member-1",),
        resource_ids=(),
        revision=7,
        title="must stay private",
        can_reveal=False,
        share_busy=True,
    )

    def fetcher(*args, **kwargs):
        del args
        return SimpleNamespace(
            items=(conflict,), complete=True, checked_through=kwargs["end_utc"]
        )

    checked = recheck_for_write(
        object(),
        SimpleNamespace(id=41, household_id=None),
        candidate,
        expected_conflict_token=None,
        allow_overlap=True,
        occurrence_fetcher=fetcher,
        allow_missing_preview=True,
    )

    assert checked.token.startswith("v1.")
    assert checked.result.complete is True
    assert [item.severity.value for item in checked.result.conflicts] == ["blocking"]


def test_series_restore_conflict_review_rolls_back_then_accepts_exact_token(
    calendar_session,
) -> None:
    session, parent, _, _, members = calendar_session
    candidate = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            conflict_event_payload(
                members,
                title="Deleted candidate",
                start="2027-01-15T10:00",
                end="2027-01-15T11:00",
            )
        ),
    )
    session.commit()
    deleted = delete_event_no_commit(
        session, event=candidate, identity=parent, expected_version=1
    )
    session.commit()
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            conflict_event_payload(
                members,
                title="Private blocking source",
                start="2027-01-15T10:15",
                end="2027-01-15T10:45",
            )
        ),
    )
    session.commit()

    with pytest.raises(CalendarError) as stale:
        restore_event_no_commit(
            session,
            event=deleted,
            identity=parent,
            expected_version=1,
        )
    assert stale.value.code == "stale_version"
    assert stale.value.extra == {"current_version": 2}
    session.rollback()
    deleted = session.get(CalendarEvent, deleted.id)

    with pytest.raises(CalendarError) as missing:
        restore_event_no_commit(
            session,
            event=deleted,
            identity=parent,
            expected_version=deleted.version,
        )
    error = missing.value
    assert error.code == "conflict_ack_required"
    assert set(error.extra) == {"conflict_token"}
    token = error.extra["conflict_token"]
    session.rollback()
    current = session.get(CalendarEvent, deleted.id)
    assert current.deleted_at is not None and current.version == 2

    restored = restore_event_no_commit(
        session,
        event=current,
        identity=parent,
        expected_version=2,
        conflict_acknowledgement_token=token,
    )
    session.commit()
    session.expire_all()
    durable = session.get(CalendarEvent, restored.id)
    assert durable.deleted_at is None and durable.version == 3
    notices = list(
        session.scalars(
            select(Notification).where(Notification.category == "calendar_conflict")
        )
    )
    assert len(notices) == 1
    assert notices[0].body == "A calendar item overlaps another item on your schedule."
    assert "Private blocking source" not in notices[0].body


def test_child_restore_is_limited_to_own_personal_event(calendar_session) -> None:
    session, _, child, sibling, members = calendar_session
    personal = conflict_event_payload(
        members,
        title="Child personal plan",
        start="2027-01-15T12:00",
        end="2027-01-15T13:00",
    )
    personal.update(
        {
            "scope": "personal",
            "organizer_member_id": members["affected"].id,
            "viewer_member_ids": [],
            "participants": [
                {"member_id": members["affected"].id, "role": "required"}
            ],
        }
    )
    event = create_event_no_commit(
        session, actor=child, data=EventWrite.model_validate(personal)
    )
    session.commit()
    deleted = delete_event_no_commit(
        session, event=event, identity=child, expected_version=1
    )
    session.commit()

    with pytest.raises(CalendarError) as sibling_denied:
        restore_event_no_commit(
            session,
            event=deleted,
            identity=sibling,
            expected_version=2,
        )
    assert (sibling_denied.value.code, sibling_denied.value.status_code) == (
        "not_found",
        404,
    )
    session.rollback()

    foreign = CalendarEvent(
        household_id=2,
        created_by_member_id="44444444-4444-4444-4444-444444444444",
        organizer_member_id="44444444-4444-4444-4444-444444444444",
        scope="personal",
        title="Other household item",
    )
    with pytest.raises(CalendarError) as household_denied:
        restore_event_no_commit(
            session,
            event=foreign,
            identity=child,
            expected_version=1,
        )
    assert (household_denied.value.code, household_denied.value.status_code) == (
        "not_found",
        404,
    )

    current = session.get(CalendarEvent, deleted.id)
    restored = restore_event_no_commit(
        session,
        event=current,
        identity=child,
        expected_version=2,
    )
    session.commit()
    session.expire_all()
    durable = session.get(CalendarEvent, restored.id)
    assert durable.deleted_at is None and durable.version == 3


@pytest.mark.parametrize("mode", ["incomplete", "unknown"])
def test_restore_never_issues_override_for_untrusted_coverage(
    calendar_session, monkeypatch, mode: str
) -> None:
    session, parent, _, _, members = calendar_session
    candidate = create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            conflict_event_payload(
                members,
                title="Coverage candidate",
                start="2027-01-15T14:00",
                end="2027-01-15T15:00",
            )
        ),
    )
    session.commit()
    deleted = delete_event_no_commit(
        session, event=candidate, identity=parent, expected_version=1
    )
    session.commit()

    def untrusted_fetch(*args, **kwargs):
        del args
        if mode == "unknown":
            row = SimpleNamespace(
                event_id="hidden-source",
                original_occurrence_key="2027-01-15T14:00",
                start_utc=datetime(2027, 1, 15, 14, 15, tzinfo=UTC),
                end_utc=datetime(2027, 1, 15, 14, 45, tzinfo=UTC),
                person_ids=(members["affected"].id,),
                resource_ids=(),
                revision=1,
                title="Hidden source title",
                can_reveal=False,
                share_busy=False,
            )
            return SimpleNamespace(
                items=(row,), complete=True, checked_through=kwargs["end_utc"]
            )
        return SimpleNamespace(
            items=(), complete=False, checked_through=kwargs["start_utc"]
        )

    monkeypatch.setattr(
        "app.services.calendar.read.fetch_internal_occurrences", untrusted_fetch
    )
    with pytest.raises(CalendarError) as denied:
        restore_event_no_commit(
            session,
            event=deleted,
            identity=parent,
            expected_version=2,
        )
    assert denied.value.code == "conflict_changed"
    assert denied.value.extra is None
    assert "Hidden source title" not in denied.value.message
    session.rollback()
    current = session.get(CalendarEvent, deleted.id)
    assert current.deleted_at is not None and current.version == 2


@pytest.mark.parametrize("scope", ["occurrence", "following"])
def test_scoped_restore_conflict_review_uses_exact_candidate(
    calendar_session, scope: str
) -> None:
    session, parent, _, _, members = calendar_session
    recurring = conflict_event_payload(
        members,
        title=f"Deleted {scope}",
        start="2027-01-15T10:00",
        end="2027-01-15T11:00",
    )
    recurring["recurrence"] = {
        "frequency": "daily",
        "end": {"kind": "after_count", "count": 3},
    }
    root = create_event_no_commit(
        session, actor=parent, data=EventWrite.model_validate(recurring)
    )
    session.commit()
    record = delete_scoped_no_commit(
        session,
        event=root,
        identity=parent,
        expected_version=1,
        edit_scope=scope,
        original_occurrence_key="2027-01-16T10:00",
    )
    session.commit()
    create_event_no_commit(
        session,
        actor=parent,
        data=EventWrite.model_validate(
            conflict_event_payload(
                members,
                title="Scoped private blocking source",
                start="2027-01-16T10:15",
                end="2027-01-16T10:45",
            )
        ),
    )
    session.commit()
    tombstone = session.get(CalendarEvent, record.event.id)
    restored_record = scoped_record_for_event(session, event=tombstone)

    with pytest.raises(CalendarError) as missing:
        restore_record_no_commit(
            session,
            record=restored_record,
            identity=parent,
            expected_version=tombstone.version,
            edit_scope=scope,
            original_occurrence_key="2027-01-16T10:00",
            conflict_acknowledgement_token=None,
        )
    assert missing.value.code == "conflict_ack_required"
    token = missing.value.extra["conflict_token"]
    session.rollback()
    tombstone = session.get(CalendarEvent, record.event.id)
    restored = restore_record_no_commit(
        session,
        record=scoped_record_for_event(session, event=tombstone),
        identity=parent,
        expected_version=tombstone.version,
        edit_scope=scope,
        original_occurrence_key="2027-01-16T10:00",
        conflict_acknowledgement_token=token,
    )
    session.commit()
    session.expire_all()
    assert session.get(CalendarEvent, restored.id).deleted_at is None
