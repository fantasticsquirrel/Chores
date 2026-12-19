from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from household_fixtures import household_with_owner

from app.db import Base, _apply_sqlite_pragmas
from app.models import ALL_MODELS
from app.models.calendar_alerts import CalendarReminderTrigger
from app.models.identity import User
from app.services.calendar import alert_materialization, alerts_due
from app.services.calendar.alert_preferences import get_or_create_preferences

_ = ALL_MODELS


def test_mixed_claimed_outcomes_are_flushed_before_session_expiry(
    tmp_path: Path, monkeypatch
) -> None:
    engine = create_engine(
        f"sqlite:///{tmp_path / 'mixed-due-outcomes.db'}", future=True
    )
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    now = datetime(2034, 1, 2, 12, tzinfo=UTC)
    trigger_ids: dict[str, str] = {}
    with Session(engine, expire_on_commit=False) as session:
        household = household_with_owner(session, name="Due outcomes", timezone="UTC")
        owner_id = household.owner_user_id
        for key in ("invalidated", "expired", "deferred"):
            trigger = CalendarReminderTrigger(
                household_id=household.id,
                user_id=owner_id,
                kind="morning_digest",
                channels_json='["in_app"]',
                logical_key=f"calendar:test:{key}",
                due_at=now - timedelta(minutes=1),
                expires_at=now + timedelta(hours=1),
                rule_revision=1,
            )
            session.add(trigger)
            session.flush()
            trigger_ids[key] = trigger.id
        session.commit()

    monkeypatch.setattr(
        alert_materialization, "refresh_due_window_no_commit", lambda *_args, **_kwargs: 0
    )
    monkeypatch.setattr(
        alerts_due, "_materialize_digest_triggers", lambda *_args, **_kwargs: 0
    )

    def fake_process(
        _session: Session, trigger: CalendarReminderTrigger, current: datetime
    ) -> str:
        outcome = trigger.logical_key.rsplit(":", 1)[-1]
        trigger.lease_expires_at = None
        if outcome == "invalidated":
            trigger.state = "invalidated"
            trigger.invalidated_at = current.replace(tzinfo=None)
            trigger.invalidation_reason = "access_disabled"
        elif outcome == "expired":
            trigger.state = "expired"
            trigger.invalidation_reason = "usefulness_expired"
        else:
            trigger.state = "scheduled"
            trigger.due_at = (current + timedelta(hours=1)).replace(tzinfo=None)
        return outcome

    monkeypatch.setattr(alerts_due, "_process_claimed", fake_process)
    with Session(engine, expire_on_commit=False) as session:
        result = alerts_due.run_calendar_due_pass_in_session(
            session, now=now, limit=3
        )
        session.commit()

    assert result == {
        "claimed": 3,
        "invalidated": 1,
        "expired": 1,
        "deferred": 1,
    }
    with Session(engine) as persisted:
        invalidated = persisted.get(
            CalendarReminderTrigger, trigger_ids["invalidated"]
        )
        expired = persisted.get(CalendarReminderTrigger, trigger_ids["expired"])
        deferred = persisted.get(CalendarReminderTrigger, trigger_ids["deferred"])
        assert invalidated is not None
        assert invalidated.state == "invalidated"
        assert invalidated.invalidation_reason == "access_disabled"
        assert invalidated.lease_expires_at is None
        assert expired is not None
        assert expired.state == "expired"
        assert expired.invalidation_reason == "usefulness_expired"
        assert expired.lease_expires_at is None
        assert deferred is not None
        assert deferred.state == "scheduled"
        assert deferred.due_at == (now + timedelta(hours=1)).replace(tzinfo=None)
        assert deferred.lease_expires_at is None
    engine.dispose()


def test_digest_rematerialization_keeps_terminal_key_but_allows_next_window(
    tmp_path: Path, monkeypatch
) -> None:
    engine = create_engine(
        f"sqlite:///{tmp_path / 'digest-rematerialization.db'}", future=True
    )
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    first_window = datetime(2034, 1, 2, 7, 30, tzinfo=UTC)
    with Session(engine, expire_on_commit=False) as session:
        household = household_with_owner(
            session, name="Digest outcomes", timezone="UTC"
        )
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        preference = get_or_create_preferences(session, user=owner)
        preference.morning_digest = True
        preference.version = 3
        terminal = CalendarReminderTrigger(
            household_id=household.id,
            user_id=owner.id,
            kind="morning_digest",
            channels_json='["in_app"]',
            logical_key=f"calendar:morning_digest:{owner.id}:2034-01-02",
            due_at=datetime(2034, 1, 2, 7),
            expires_at=datetime(2034, 1, 2, 9),
            rule_revision=2,
            state="invalidated",
            invalidated_at=datetime(2034, 1, 2, 6),
            invalidation_reason="category_disabled",
        )
        session.add(terminal)
        session.flush()

        monkeypatch.setattr(
            alerts_due, "active_calendar_user", lambda *_args, **_kwargs: True
        )
        monkeypatch.setattr(
            alert_materialization,
            "fair_digest_users",
            lambda *_args, **_kwargs: [owner],
        )

        assert alerts_due._materialize_digest_triggers(
            session, now=first_window, limit=10
        ) == 0
        assert terminal.state == "invalidated"
        assert terminal.rule_revision == 2
        assert terminal.invalidation_reason == "category_disabled"

        next_window = first_window + timedelta(days=1)
        assert alerts_due._materialize_digest_triggers(
            session, now=next_window, limit=10
        ) == 1
        rows = session.scalars(
            select(CalendarReminderTrigger).order_by(
                CalendarReminderTrigger.logical_key
            )
        ).all()
        assert len(rows) == 2
        assert {row.logical_key for row in rows} == {
            f"calendar:morning_digest:{owner.id}:2034-01-02",
            f"calendar:morning_digest:{owner.id}:2034-01-03",
        }
        assert terminal.state == "invalidated"
    engine.dispose()
