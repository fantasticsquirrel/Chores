from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models import User
from app.models.calendar import CalendarEvent
from app.services.calendar.access import (
    CalendarError,
    actor_member,
    sync_household_members,
)
from app.services.calendar.writing import delete_event_no_commit, restore_event_no_commit
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


def test_sqlite_restore_window_is_utc_and_fails_closed_after_expiry(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-restore.db'}")
    monkeypatch.setenv("SECRET_KEY", "s" * 32)
    get_settings.cache_clear()
    settings = get_settings()
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)

    with factory() as session:
        household = household_with_owner(session, name="Home", timezone="UTC")
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        owner.created_at = datetime(2026, 1, 1, 12, tzinfo=UTC)
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        sync_household_members(session, household_id=household.id)
        owner_member = actor_member(session, owner)
        events = [
            CalendarEvent(
                household_id=household.id,
                created_by_member_id=owner_member.id,
                organizer_member_id=owner_member.id,
                scope="family",
                title=title,
                tags_json="[]",
                status="confirmed",
                busy_mode="busy",
                all_day=False,
                start_local="2026-12-22T15:30",
                end_local="2026-12-22T16:30",
                timezone="UTC",
                start_utc=datetime(2026, 12, 22, 15, 30, tzinfo=UTC),
                end_utc=datetime(2026, 12, 22, 16, 30, tzinfo=UTC),
                screen_mode="hidden",
            )
            for title in ("Fresh undo", "Expired undo")
        ]
        session.add_all(events)
        session.flush()
        for event in events:
            delete_event_no_commit(session, event=event, identity=owner, expected_version=1)
        events[1].recoverable_until = datetime.now(UTC) - timedelta(seconds=1)
        fresh_id, expired_id, owner_id = events[0].id, events[1].id, owner.id
        session.commit()

    with factory() as session:
        owner = session.get(User, owner_id)
        fresh = session.get(CalendarEvent, fresh_id)
        expired = session.get(CalendarEvent, expired_id)
        assert owner is not None and fresh is not None and expired is not None
        assert (
            fresh.recoverable_until is not None
            and fresh.recoverable_until.tzinfo is None
        )
        assert (
            expired.recoverable_until is not None
            and expired.recoverable_until.tzinfo is None
        )

        restored = restore_event_no_commit(
            session, event=fresh, identity=owner, expected_version=2
        )
        assert restored.status == "confirmed"
        with pytest.raises(CalendarError) as rejected:
            restore_event_no_commit(
                session, event=expired, identity=owner, expected_version=2
            )
        assert (rejected.value.code, rejected.value.message, rejected.value.status_code) == (
            "not_found",
            "Event not found.",
            404,
        )
        assert rejected.value.extra is None
        session.commit()

    with factory() as session:
        fresh = session.scalar(
            select(CalendarEvent).where(CalendarEvent.id == fresh_id)
        )
        expired = session.scalar(
            select(CalendarEvent).where(CalendarEvent.id == expired_id)
        )
        assert fresh is not None and fresh.status == "confirmed" and fresh.version == 3
        assert fresh.deleted_at is None and fresh.recoverable_until is None
        assert expired is not None and expired.status == "deleted" and expired.version == 2
        assert expired.deleted_at is not None and expired.recoverable_until is not None
