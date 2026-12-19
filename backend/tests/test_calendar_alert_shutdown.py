from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from household_fixtures import household_with_owner

from app.config import get_settings
from app.db import (
    Base,
    _apply_sqlite_pragmas,
    get_session_factory,
    initialize_database,
)
from app.models import ALL_MODELS
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderTrigger
from app.models.enums import UserRole
from app.models.identity import User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification, NotificationDeliveryAttempt
from app.services.calendar.alert_authorization import authorized_link_metadata
from app.services.calendar.alert_shutdown import suppress_calendar_for_shutdown
from app.services.modules import ModuleService

_ = ALL_MODELS
NOW = datetime(2034, 2, 3, 12, tzinfo=UTC)


def _engine(path: Path):
    engine = create_engine(f"sqlite:///{path}", future=True)
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    return engine


def _notification(
    session: Session,
    *,
    household_id: int,
    user_id: int,
    module_key: str = "calendar",
    target_kind: str | None = "generic_removal",
) -> Notification:
    row = Notification(
        household_id=household_id,
        user_id=user_id,
        module_key=module_key,
        category="calendar_removal" if module_key == "calendar" else "general",
        title="Private title",
        body="Private body",
        in_app_visible=True,
    )
    session.add(row)
    session.flush()
    if target_kind is not None:
        session.add(
            CalendarNotificationLink(
                notification_id=row.id,
                household_id=household_id,
                user_id=user_id,
                target_kind=target_kind,
            )
        )
        session.flush()
    return row


def _trigger(
    session: Session,
    *,
    household_id: int,
    user_id: int,
    key: str,
    state: str,
) -> CalendarReminderTrigger:
    row = CalendarReminderTrigger(
        household_id=household_id,
        user_id=user_id,
        kind="morning_digest",
        channels_json='["in_app"]',
        logical_key=f"calendar:shutdown:{key}",
        due_at=NOW,
        expires_at=NOW + timedelta(hours=2),
        rule_revision=1,
        state=state,
        lease_expires_at=(NOW + timedelta(minutes=2) if state == "processing" else None),
    )
    session.add(row)
    session.flush()
    return row


def test_household_shutdown_suppresses_all_pending_calendar_work_only(
    tmp_path: Path,
) -> None:
    engine = _engine(tmp_path / "household-shutdown.db")
    with Session(engine, expire_on_commit=False) as session:
        first = household_with_owner(session, name="First", timezone="UTC")
        second = household_with_owner(session, name="Second", timezone="UTC")
        first_user = session.get(User, first.owner_user_id)
        second_user = session.get(User, second.owner_user_id)
        assert first_user is not None and second_user is not None

        pending_triggers = [
            _trigger(
                session,
                household_id=first.id,
                user_id=first_user.id,
                key=state,
                state=state,
            )
            for state in ("scheduled", "processing", "queued")
        ]
        delivered_trigger = _trigger(
            session,
            household_id=first.id,
            user_id=first_user.id,
            key="dismissed",
            state="dismissed",
        )
        other_trigger = _trigger(
            session,
            household_id=second.id,
            user_id=second_user.id,
            key="other-household",
            state="scheduled",
        )
        linked = _notification(
            session, household_id=first.id, user_id=first_user.id
        )
        orphan = _notification(
            session,
            household_id=first.id,
            user_id=first_user.id,
            target_kind=None,
        )
        chores = _notification(
            session,
            household_id=first.id,
            user_id=first_user.id,
            module_key="chores",
            target_kind=None,
        )
        other = _notification(
            session, household_id=second.id, user_id=second_user.id
        )
        attempts = []
        for index, status in enumerate(
            ("pending", "retry", "processing", "accepted", "receipt_processing")
        ):
            attempt = NotificationDeliveryAttempt(
                notification_id=linked.id,
                channel=(f"push:{index}" if index < 3 else f"native:{index}"),
                status=status,
                attempted_at=NOW - timedelta(minutes=10),
                error_message="private-provider-state",
            )
            session.add(attempt)
            attempts.append(attempt)
        history = NotificationDeliveryAttempt(
            notification_id=linked.id,
            channel="native:history",
            status="provider_delivered",
            attempted_at=NOW,
            error_message="receipt_ok",
        )
        orphan_attempt = NotificationDeliveryAttempt(
            notification_id=orphan.id,
            channel="push:orphan",
            status="pending",
            attempted_at=NOW,
        )
        chores_attempt = NotificationDeliveryAttempt(
            notification_id=chores.id,
            channel="push:chores",
            status="pending",
            attempted_at=NOW,
        )
        other_attempt = NotificationDeliveryAttempt(
            notification_id=other.id,
            channel="native:other",
            status="accepted",
            attempted_at=NOW,
        )
        session.add_all((history, orphan_attempt, chores_attempt, other_attempt))
        session.flush()
        linked_link = session.get(CalendarNotificationLink, linked.id)
        other_link = session.get(CalendarNotificationLink, other.id)
        assert linked_link is not None and other_link is not None

        suppress_calendar_for_shutdown(
            session,
            household_id=first.id,
            user_id=None,
            reason="module_disabled",
        )

        assert {row.state for row in pending_triggers} == {"invalidated"}
        assert all(row.lease_expires_at is None for row in pending_triggers)
        assert all(row.invalidation_reason == "module_disabled" for row in pending_triggers)
        assert delivered_trigger.state == "dismissed"
        assert other_trigger.state == "scheduled"
        assert linked_link.invalidated_at is not None
        assert linked_link.invalidation_reason == "module_disabled"
        assert other_link.invalidated_at is None
        assert {row.status for row in attempts} == {"disabled"}
        assert all(row.error_message == "policy_disabled" for row in attempts)
        assert orphan_attempt.status == "disabled"
        assert history.status == "provider_delivered"
        assert history.error_message == "receipt_ok"
        assert chores_attempt.status == "pending"
        assert other_attempt.status == "accepted"
        assert linked.in_app_visible is False
        assert orphan.in_app_visible is False
        assert chores.in_app_visible is True
        assert other.in_app_visible is True
        assert linked.title == "Private title" and linked.body == "Private body"
        assert authorized_link_metadata(
            session, notification=linked, user=first_user
        ) is None
    engine.dispose()


def test_user_scope_validation_global_scope_and_rollback(tmp_path: Path) -> None:
    engine = _engine(tmp_path / "scope-and-rollback.db")
    with Session(engine, expire_on_commit=False) as session:
        household = household_with_owner(session, name="Scope", timezone="UTC")
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        peer = User(
            id=owner.id + 100,
            household_id=household.id,
            email="peer@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            active=True,
        )
        session.add(peer)
        session.flush()
        owner_trigger = _trigger(
            session,
            household_id=household.id,
            user_id=owner.id,
            key="owner",
            state="scheduled",
        )
        peer_trigger = _trigger(
            session,
            household_id=household.id,
            user_id=peer.id,
            key="peer",
            state="scheduled",
        )
        owner_notification = _notification(
            session, household_id=household.id, user_id=owner.id
        )
        peer_notification = _notification(
            session, household_id=household.id, user_id=peer.id
        )
        session.commit()
        owner_trigger_id, peer_trigger_id = owner_trigger.id, peer_trigger.id
        owner_notification_id = owner_notification.id
        peer_notification_id = peer_notification.id

        with pytest.raises(ValueError):
            suppress_calendar_for_shutdown(
                session,
                household_id=None,
                user_id=owner.id,
                reason="module_access_removed",
            )
        with pytest.raises(ValueError):
            suppress_calendar_for_shutdown(
                session,
                household_id=household.id,
                user_id=None,
                reason="module_access_removed",
            )
        with pytest.raises(ValueError):
            suppress_calendar_for_shutdown(
                session,
                household_id=household.id,
                user_id=owner.id,
                reason="module_disabled",
            )

        suppress_calendar_for_shutdown(
            session,
            household_id=household.id,
            user_id=owner.id,
            reason="module_access_removed",
        )
        assert owner_trigger.state == "invalidated"
        assert peer_trigger.state == "scheduled"
        assert owner_notification.in_app_visible is False
        assert peer_notification.in_app_visible is True
        session.rollback()

    with Session(engine, expire_on_commit=False) as persisted:
        assert persisted.get(CalendarReminderTrigger, owner_trigger_id).state == "scheduled"
        assert persisted.get(CalendarReminderTrigger, peer_trigger_id).state == "scheduled"
        assert persisted.get(Notification, owner_notification_id).in_app_visible is True
        assert persisted.get(Notification, peer_notification_id).in_app_visible is True
        suppress_calendar_for_shutdown(
            persisted,
            household_id=None,
            user_id=None,
            reason="module_disabled",
        )
        assert persisted.get(CalendarReminderTrigger, owner_trigger_id).state == "invalidated"
        assert persisted.get(CalendarReminderTrigger, peer_trigger_id).state == "invalidated"
        assert persisted.get(Notification, owner_notification_id).in_app_visible is False
        assert persisted.get(Notification, peer_notification_id).in_app_visible is False
    engine.dispose()


def test_shutdown_rows_are_skipped_by_real_workers_with_fake_providers(
    tmp_path: Path, monkeypatch
) -> None:
    database_path = tmp_path / "worker-shutdown.db"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{database_path}")
    monkeypatch.setenv("SECRET_KEY", "s" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    monkeypatch.setenv("PUSH_VAPID_PRIVATE_KEY", "offline-only")
    monkeypatch.setenv("NATIVE_PUSH_ENABLED", "true")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(session, name="Workers", timezone="UTC")
        ModuleService().ensure_catalog(session)
        session.add(
            HouseholdModuleAccess(
                household_id=household.id, module_key="calendar", enabled=False
            )
        )
        notification = _notification(
            session,
            household_id=household.id,
            user_id=household.owner_user_id,
        )
        session.add_all(
            (
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel="push:99",
                    status="processing",
                    attempted_at=NOW - timedelta(minutes=10),
                ),
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel="native:99",
                    status="receipt_processing",
                    attempted_at=NOW - timedelta(minutes=10),
                ),
            )
        )
        session.flush()
        household_id = household.id
        notification_id = notification.id
        suppress_calendar_for_shutdown(
            session,
            household_id=household_id,
            user_id=None,
            reason="module_disabled",
        )
        session.commit()

    with factory() as session:
        ModuleService().set_household_access(
            session,
            household_id=household_id,
            module_key="calendar",
            enabled=True,
        )
        persisted = session.get(Notification, notification_id)
        persisted_link = session.get(CalendarNotificationLink, notification_id)
        assert persisted is not None and persisted.in_app_visible is False
        assert persisted.title == "Private title" and persisted.body == "Private body"
        assert persisted_link is not None and persisted_link.invalidated_at is not None
        session.commit()

    browser_calls: list[dict] = []
    native_send_calls: list[dict] = []
    native_receipt_calls: list[dict] = []
    from app.services.native_push_delivery import process_pending_native_push_deliveries
    from app.services.notification_push import process_pending_push_deliveries

    assert process_pending_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: browser_calls.append(kwargs),
    ) == {}
    assert process_pending_native_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: native_send_calls.append(kwargs),
        receipt_reader=lambda **kwargs: native_receipt_calls.append(kwargs),
    ) == {}
    assert browser_calls == []
    assert native_send_calls == []
    assert native_receipt_calls == []
    get_settings.cache_clear()
