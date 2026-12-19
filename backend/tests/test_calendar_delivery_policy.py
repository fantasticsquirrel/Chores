from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from household_fixtures import household_with_owner

from app.api.notifications import get_my_notification, list_my_notifications
from app.config import get_settings
from app.db import Base, _apply_sqlite_pragmas, get_session_factory, initialize_database
from app.models import (
    ALL_MODELS,
    AuthSession,
    Child,
    NativePushSubscription,
    Notification,
    NotificationDeliveryAttempt,
    PushSubscription,
)
from app.models.calendar import (
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventOccurrenceResponse,
    CalendarEventParticipant,
    CalendarEventTransportLeg,
    CalendarMember,
)
from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderMute,
    CalendarReminderTrigger,
)
from app.models.calendar_requests import CalendarRequest
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.models.modules import HouseholdModuleAccess
from app.schemas.calendar_alerts import CalendarReminderPreferenceChanges
from app.services.calendar.alert_preferences import (
    apply_preference_changes,
    get_or_create_preferences,
    sync_preferences_from_compatibility,
)
from app.services.calendar.alert_recipients import event_reminder_users
from app.services.calendar.alert_authorization import (
    authorized_link_metadata,
    calendar_notification_category_enabled,
)
from app.services.calendar.alerts import (
    CalendarChange,
    materialize_event_triggers,
    record_event_change,
)
from app.services.modules import ModuleService
from app.services.notification_preferences import update_user_notification_settings

_ = ALL_MODELS
NOW = datetime(2032, 6, 1, 12, tzinfo=UTC)


@pytest.fixture
def session(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'delivery-policy.db'}", future=True)
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False, expire_on_commit=False) as value:
        yield value
    engine.dispose()


def _user_member(
    session: Session,
    *,
    household_id: int,
    user_id: int,
    label: str,
    child_id: int | None = None,
) -> tuple[User, CalendarMember]:
    user = User(
        id=user_id,
        household_id=household_id,
        email=f"{label}@example.test",
        password_hash="unused",
        role=UserRole.CHILD if child_id else UserRole.PARENT,
        child_id=child_id,
        active=True,
    )
    member = CalendarMember(
        id=f"00000000-0000-0000-0000-{user_id:012d}",
        household_id=household_id,
        kind="child" if child_id else "parent",
        user_id=None if child_id else user_id,
        child_id=child_id,
        display_name=label,
        accent="#123456",
    )
    session.add(user)
    session.flush()
    session.add(member)
    session.flush()
    return user, member


def _event(session: Session, *, owner: CalendarMember, event_id: str) -> CalendarEvent:
    row = CalendarEvent(
        id=event_id,
        household_id=owner.household_id,
        created_by_member_id=owner.id,
        organizer_member_id=owner.id,
        scope="selected",
        title="Synthetic private appointment",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2032-06-01T14:00",
        end_local="2032-06-01T15:00",
        timezone="UTC",
        start_utc=NOW + timedelta(hours=2),
        end_utc=NOW + timedelta(hours=3),
        screen_mode="hidden",
        version=4,
    )
    session.add(row)
    session.flush()
    return row


def test_recipient_policy_separates_viewers_supervisors_declines_followers_and_drivers(
    session: Session,
) -> None:
    household = Household(id=1, name="Home", timezone="UTC", owner_user_id=1)
    session.add(household)
    session.flush()
    supervisor, supervisor_member = _user_member(
        session, household_id=1, user_id=1, label="supervisor"
    )
    viewer, viewer_member = _user_member(
        session, household_id=1, user_id=2, label="viewer"
    )
    follower, follower_member = _user_member(
        session, household_id=1, user_id=3, label="follower"
    )
    driver, driver_member = _user_member(
        session, household_id=1, user_id=4, label="driver"
    )
    declined, declined_member = _user_member(
        session, household_id=1, user_id=5, label="declined"
    )
    child = Child(id=1, household_id=1, name="child", active=True)
    session.add(child)
    session.flush()
    child_user, child_member = _user_member(
        session, household_id=1, user_id=6, label="child", child_id=child.id
    )
    ModuleService().ensure_catalog(session)
    session.add(HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True))
    event = _event(session, owner=supervisor_member, event_id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
    session.add_all(
        (
            CalendarEventGrant(event_id=event.id, household_id=1, member_id=viewer_member.id, permission="view"),
            CalendarEventGrant(event_id=event.id, household_id=1, member_id=driver_member.id, permission="view"),
            CalendarEventParticipant(event_id=event.id, household_id=1, member_id=follower_member.id, role="follower", response="going"),
            CalendarEventParticipant(event_id=event.id, household_id=1, member_id=declined_member.id, role="required", response="declined"),
            CalendarEventParticipant(event_id=event.id, household_id=1, member_id=child_member.id, role="required", response="going"),
            CalendarEventTransportLeg(
                event_id=event.id,
                household_id=1,
                driver_member_id=driver_member.id,
                kind="pickup",
                start_local="2032-06-01T15:00",
                end_local="2032-06-01T15:30",
                timezone="UTC",
                resource_ids_json="[]",
            ),
        )
    )
    session.flush()
    session.add(
        CalendarEventOccurrenceResponse(
            event_id=event.id,
            member_id=child_member.id,
            household_id=1,
            original_occurrence_key="2032-06-01T14:00",
            response="declined",
            responded_at=NOW,
        )
    )
    session.flush()

    recipients = event_reminder_users(
        session,
        root_event=event,
        original_occurrence_key="2032-06-01T14:00",
    )

    assert {row.id for row in recipients} == {follower.id, driver.id}
    assert supervisor.id not in {row.id for row in recipients}
    assert viewer.id not in {row.id for row in recipients}
    assert declined.id not in {row.id for row in recipients}
    assert child_user.id not in {row.id for row in recipients}

    all_users = [supervisor, viewer, follower, driver, declined, child_user]
    assert materialize_event_triggers(
        session,
        event,
        all_users,
        "2032-06-01T14:00",
        now=NOW,
    ) == 2
    assert {
        row.user_id for row in session.scalars(select(CalendarReminderTrigger)).all()
    } == {follower.id, driver.id}

    for row in session.scalars(select(CalendarReminderTrigger)).all():
        row.state = "invalidated"
    session.add(
        CalendarReminderMute(
            household_id=1, user_id=follower.id, event_id=event.id
        )
    )
    event.version += 1
    session.flush()
    assert materialize_event_triggers(
        session,
        event,
        all_users,
        "2032-06-01T14:00",
        now=NOW,
    ) == 1
    current = session.scalars(
        select(CalendarReminderTrigger).where(CalendarReminderTrigger.state == "scheduled")
    ).all()
    assert [row.user_id for row in current] == [driver.id]

    preference = get_or_create_preferences(session, user=driver)
    apply_preference_changes(
        session,
        user=driver,
        expected_version=preference.version,
        changes=CalendarReminderPreferenceChanges(upcoming=False),
    )
    event.version += 1
    session.flush()
    assert materialize_event_triggers(
        session,
        event,
        all_users,
        "2032-06-01T14:00",
        now=NOW,
    ) == 0


def test_invitation_and_removal_notices_follow_recipient_not_visibility_policy(
    session: Session,
) -> None:
    household = Household(id=1, name="Home", timezone="UTC", owner_user_id=1)
    session.add(household)
    session.flush()
    actor, actor_member = _user_member(
        session, household_id=1, user_id=1, label="actor"
    )
    invitee, invitee_member = _user_member(
        session, household_id=1, user_id=2, label="invitee"
    )
    viewer, viewer_member = _user_member(
        session, household_id=1, user_id=3, label="viewer"
    )
    ModuleService().ensure_catalog(session)
    session.add(HouseholdModuleAccess(household_id=1, module_key="calendar", enabled=True))
    event = _event(
        session,
        owner=actor_member,
        event_id="dddddddd-dddd-dddd-dddd-dddddddddddd",
    )
    participant = CalendarEventParticipant(
        event_id=event.id,
        household_id=1,
        member_id=invitee_member.id,
        role="follower",
        response="going",
    )
    session.add_all(
        (
            participant,
            CalendarEventGrant(
                event_id=event.id,
                household_id=1,
                member_id=viewer_member.id,
                permission="view",
            ),
        )
    )
    session.flush()

    result = record_event_change(
        session,
        household_id=1,
        actor=actor,
        event=event,
        change=CalendarChange(kind="created"),
    )
    assert result.notifications_created == 1
    invitation = session.scalars(select(Notification)).one()
    assert invitation.user_id == invitee.id
    assert invitation.category == "calendar_invitation"
    assert viewer.id != invitation.user_id
    session.add(
        NotificationDeliveryAttempt(
            notification_id=invitation.id,
            channel="push:99",
            status="pending",
            attempted_at=NOW,
        )
    )
    session.delete(participant)
    event.version += 1
    session.flush()

    first = record_event_change(
        session,
        household_id=1,
        actor=actor,
        event=event,
        change=CalendarChange(
            kind="updated", removed_person_ids=(invitee_member.id,)
        ),
    )
    event.version += 1
    second = record_event_change(
        session,
        household_id=1,
        actor=actor,
        event=event,
        change=CalendarChange(
            kind="updated", removed_person_ids=(invitee_member.id,)
        ),
    )
    assert first.notifications_created == 1
    assert second.notifications_created == 0
    assert session.scalar(
        select(NotificationDeliveryAttempt.status).where(
            NotificationDeliveryAttempt.notification_id == invitation.id
        )
    ) == "disabled"
    removals = session.scalars(
        select(Notification).where(Notification.category == "calendar_removal")
    ).all()
    assert len(removals) == 1
    assert event.title not in removals[0].title
    assert event.title not in removals[0].body
    metadata, url = authorized_link_metadata(
        session, notification=removals[0], user=invitee
    )
    assert metadata["link"] is None
    assert url == ""


def test_non_trigger_categories_keep_distinct_current_consent(session: Session) -> None:
    household = Household(id=1, name="Home", timezone="UTC", owner_user_id=1)
    session.add(household)
    session.flush()
    user, _ = _user_member(session, household_id=1, user_id=1, label="owner")
    settings = update_user_notification_settings(
        session,
        user.id,
        "calendar",
        {
            "invitations": False,
            "request_decisions": False,
            "changes": False,
            "cancellations": True,
            "conflict_alerts": False,
            "morning_digest": True,
            "weekly_digest": True,
            "upcoming": True,
        },
    )
    sync_preferences_from_compatibility(session, user=user, settings=settings)
    expected = {
        "upcoming": True,
        "calendar_invitation": False,
        "calendar_request": False,
        "calendar_change": False,
        "calendar_removal": False,
        "calendar_cancellation": True,
        "calendar_conflict": False,
        "morning_digest": True,
        "weekly_digest": True,
        "unknown_calendar_category": False,
    }
    for category, allowed in expected.items():
        notification = Notification(
            household_id=1,
            user_id=user.id,
            module_key="calendar",
            category=category,
            title="Synthetic",
            body="Synthetic",
        )
        assert calendar_notification_category_enabled(
            session, notification=notification, user=user
        ) is allowed


def _configure_delivery_db(tmp_path: Path, monkeypatch) -> dict[str, object]:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'provider-policy.db'}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    monkeypatch.setenv("PUSH_VAPID_PRIVATE_KEY", "offline-private-key")
    monkeypatch.setenv("NATIVE_PUSH_ENABLED", "true")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as db:
        household = household_with_owner(db, name="Delivery", timezone="UTC")
        owner = db.get(User, household.owner_user_id)
        assert owner is not None
        ModuleService().ensure_catalog(db)
        db.add(HouseholdModuleAccess(household_id=household.id, module_key="calendar", enabled=True))
        member = CalendarMember(
            id="11111111-1111-1111-1111-111111111111",
            household_id=household.id,
            kind="parent",
            user_id=owner.id,
            display_name="Owner",
            accent="#123456",
        )
        db.add(member)
        db.flush()
        event = _event(db, owner=member, event_id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
        event.scope = "personal"
        settings = update_user_notification_settings(
            db,
            owner.id,
            "calendar",
            {
                "browser_push_enabled": True,
                "native_push_enabled": True,
                "quiet_hours_enabled": False,
                "changes": True,
                "request_decisions": True,
            },
        )
        preference = sync_preferences_from_compatibility(db, user=owner, settings=settings)
        auth = AuthSession(
            user_id=owner.id,
            token_hash="f" * 64,
            expires_at=NOW + timedelta(days=2),
        )
        db.add(auth)
        db.flush()
        browser = PushSubscription(
            user_id=owner.id,
            endpoint="https://fcm.googleapis.com/fcm/send/offline",
            p256dh="p",
            auth="a",
            device_label="browser",
            enabled=True,
            last_seen_at=NOW,
        )
        native = NativePushSubscription(
            user_id=owner.id,
            household_id=household.id,
            session_id=auth.id,
            token="ExpoPushToken[calendar_policy_fixture]",
            platform="android",
            enabled=True,
            last_seen_at=NOW,
        )
        db.add_all((browser, native))
        db.flush()
        db.commit()
        return {
            "factory": factory,
            "household_id": household.id,
            "owner_id": owner.id,
            "event_id": event.id,
            "preference_version": preference.version,
            "browser_id": browser.id,
            "native_id": native.id,
            "auth_id": auth.id,
        }


def _queued_change(db: Session, seed: dict[str, object], *, suffix: str) -> Notification:
    notification = Notification(
        household_id=seed["household_id"],
        user_id=seed["owner_id"],
        module_key="calendar",
        category="calendar_change",
        title="Private title must stay in the inbox",
        body="Private body must stay in the inbox",
        link_url="",
        dedup_key=f"calendar-change-{suffix}",
        in_app_visible=True,
        expires_at=NOW + timedelta(days=1),
    )
    db.add(notification)
    db.flush()
    db.add(
        CalendarNotificationLink(
            notification_id=notification.id,
            household_id=seed["household_id"],
            user_id=seed["owner_id"],
            target_kind="calendar_event",
            event_id=seed["event_id"],
        )
    )
    db.add_all(
        (
            NotificationDeliveryAttempt(
                notification_id=notification.id,
                channel=f"push:{seed['browser_id']}",
                status="pending",
                attempted_at=NOW,
                error_message="attempts=0",
            ),
            NotificationDeliveryAttempt(
                notification_id=notification.id,
                channel=f"native:{seed['native_id']}",
                status="pending",
                attempted_at=NOW,
                error_message=json.dumps(
                    {"session_id": seed["auth_id"], "sends": 0, "receipts": 0}
                ),
            ),
        )
    )
    db.flush()
    return notification


def _queued_request(db: Session, seed: dict[str, object]) -> Notification:
    request = CalendarRequest(
        id="cccccccc-cccc-cccc-cccc-cccccccccccc",
        household_id=seed["household_id"],
        requester_user_id=seed["owner_id"],
        requester_member_id="11111111-1111-1111-1111-111111111111",
        requester_display_name="Owner",
        requester_accent="#123456",
        kind="new_event",
        state="pending",
        proposal={"title": "Synthetic request"},
        proposal_start_at=NOW + timedelta(hours=4),
        expires_at=NOW + timedelta(hours=4),
        version=1,
    )
    db.add(request)
    db.flush()
    notification = Notification(
        household_id=seed["household_id"],
        user_id=seed["owner_id"],
        module_key="calendar",
        category="calendar_request",
        title="Request decision",
        body="Request decision",
        dedup_key="calendar-request-compat",
        in_app_visible=True,
        expires_at=NOW + timedelta(days=1),
    )
    db.add(notification)
    db.flush()
    db.add(
        CalendarNotificationLink(
            notification_id=notification.id,
            household_id=seed["household_id"],
            user_id=seed["owner_id"],
            target_kind="calendar_request",
            request_id=request.id,
        )
    )
    db.add_all(
        (
            NotificationDeliveryAttempt(
                notification_id=notification.id,
                channel=f"push:{seed['browser_id']}",
                status="pending",
                attempted_at=NOW,
                error_message="attempts=0",
            ),
            NotificationDeliveryAttempt(
                notification_id=notification.id,
                channel=f"native:{seed['native_id']}",
                status="pending",
                attempted_at=NOW,
                error_message=json.dumps(
                    {"session_id": seed["auth_id"], "sends": 0, "receipts": 0}
                ),
            ),
        )
    )
    db.flush()
    return notification


def test_compatibility_request_disable_blocks_calendar_but_not_chores_delivery(
    tmp_path: Path, monkeypatch
) -> None:
    seed = _configure_delivery_db(tmp_path, monkeypatch)
    with seed["factory"]() as db:
        owner = db.get(User, seed["owner_id"])
        notification = _queued_request(db, seed)
        notification_id = notification.id
        assert list_my_notifications(unread=0, limit=50, session=db, user=owner).unread_count == 1
        settings = update_user_notification_settings(
            db, owner.id, "calendar", {"request_decisions": False}
        )
        sync_preferences_from_compatibility(db, user=owner, settings=settings)
        update_user_notification_settings(
            db,
            owner.id,
            "chores",
            {"push_enabled": True, "quiet_hours_start": "", "quiet_hours_end": ""},
        )
        chore_notice = Notification(
            household_id=seed["household_id"],
            user_id=seed["owner_id"],
            module_key="chores",
            category="general",
            title="Chore notice",
            body="Chore notice",
            in_app_visible=True,
        )
        db.add(chore_notice)
        db.flush()
        db.add_all(
            (
                NotificationDeliveryAttempt(
                    notification_id=chore_notice.id,
                    channel=f"push:{seed['browser_id']}",
                    status="pending",
                    attempted_at=NOW,
                    error_message="attempts=0",
                ),
                NotificationDeliveryAttempt(
                    notification_id=chore_notice.id,
                    channel=f"native:{seed['native_id']}",
                    status="pending",
                    attempted_at=NOW,
                    error_message=json.dumps(
                        {"session_id": seed["auth_id"], "sends": 0, "receipts": 0}
                    ),
                ),
            )
        )
        db.commit()
        db.expire_all()
        owner = db.get(User, seed["owner_id"])
        inbox = list_my_notifications(unread=0, limit=50, session=db, user=owner)
        assert [item.module_key for item in inbox.items] == ["chores"]
        with pytest.raises(HTTPException) as exc:
            get_my_notification(notification_id=notification_id, session=db, user=owner)
        assert exc.value.status_code == 404
        calendar_attempts = db.scalars(
            select(NotificationDeliveryAttempt).where(
                NotificationDeliveryAttempt.notification_id == notification_id
            )
        ).all()
        assert {row.status for row in calendar_attempts} == {"disabled"}
        chore_notice_id = chore_notice.id

    browser_calls: list[dict] = []
    native_calls: list[dict] = []
    monkeypatch.setattr(
        "app.security.outbound_urls.socket.getaddrinfo",
        lambda *_args, **_kwargs: [(2, 1, 6, "", ("93.184.216.34", 443))],
    )
    from app.services.native_push_delivery import process_pending_native_push_deliveries
    from app.services.notification_push import process_pending_push_deliveries

    assert process_pending_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: browser_calls.append(kwargs)
        or SimpleNamespace(status_code=201),
    ) == {"sent": 1}
    assert process_pending_native_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: native_calls.append(kwargs)
        or {"data": {"status": "ok", "id": "chores-ticket"}},
    ) == {"accepted": 1}
    assert json.loads(browser_calls[0]["data"])["data"]["notification_id"] == chore_notice_id
    assert native_calls[0]["json"]["data"]["notification_id"] == chore_notice_id


def test_primary_preference_revision_invalidates_queued_trigger_and_attempts(
    tmp_path: Path, monkeypatch
) -> None:
    seed = _configure_delivery_db(tmp_path, monkeypatch)
    with seed["factory"]() as db:
        owner = db.get(User, seed["owner_id"])
        event = db.get(CalendarEvent, seed["event_id"])
        preference = get_or_create_preferences(db, user=owner)
        assert materialize_event_triggers(db, event, [owner], None, now=NOW) == 1
        trigger = db.scalars(select(CalendarReminderTrigger)).one()
        notification = Notification(
            household_id=owner.household_id,
            user_id=owner.id,
            module_key="calendar",
            category="upcoming",
            title="Upcoming",
            body="Upcoming",
            in_app_visible=True,
            expires_at=trigger.expires_at,
        )
        db.add(notification)
        db.flush()
        trigger.state = "queued"
        trigger.notification_id = notification.id
        db.add(
            CalendarNotificationLink(
                notification_id=notification.id,
                household_id=owner.household_id,
                user_id=owner.id,
                target_kind="calendar_event",
                event_id=event.id,
            )
        )
        db.add_all(
            (
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel=f"push:{seed['browser_id']}",
                    status="pending",
                    attempted_at=NOW,
                ),
                NotificationDeliveryAttempt(
                    notification_id=notification.id,
                    channel=f"native:{seed['native_id']}",
                    status="pending",
                    attempted_at=NOW,
                    error_message=json.dumps({"session_id": seed["auth_id"], "sends": 0, "receipts": 0}),
                ),
            )
        )
        db.flush()
        apply_preference_changes(
            db,
            user=owner,
            expected_version=preference.version,
            changes=CalendarReminderPreferenceChanges(upcoming=False),
        )
        db.flush()

        assert trigger.state == "invalidated"
        assert {row.status for row in db.scalars(select(NotificationDeliveryAttempt)).all()} == {"disabled"}

    browser_calls: list[dict] = []
    native_calls: list[dict] = []
    from app.services.native_push_delivery import process_pending_native_push_deliveries
    from app.services.notification_push import process_pending_push_deliveries

    assert process_pending_push_deliveries(
        now=NOW, sender=lambda **kwargs: browser_calls.append(kwargs)
    ) == {}
    assert process_pending_native_push_deliveries(
        now=NOW, sender=lambda **kwargs: native_calls.append(kwargs)
    ) == {}
    assert browser_calls == []
    assert native_calls == []


def test_authorized_calendar_delivery_calls_both_fake_providers(
    tmp_path: Path, monkeypatch
) -> None:
    seed = _configure_delivery_db(tmp_path, monkeypatch)
    monkeypatch.setattr(
        "app.security.outbound_urls.socket.getaddrinfo",
        lambda *_args, **_kwargs: [(2, 1, 6, "", ("93.184.216.34", 443))],
    )
    with seed["factory"]() as db:
        _queued_change(db, seed, suffix="positive")
        db.commit()

    browser_calls: list[dict] = []
    native_calls: list[dict] = []
    from app.services.native_push_delivery import process_pending_native_push_deliveries
    from app.services.notification_push import process_pending_push_deliveries

    assert process_pending_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: browser_calls.append(kwargs)
        or SimpleNamespace(status_code=201),
    ) == {"sent": 1}
    assert process_pending_native_push_deliveries(
        now=NOW,
        sender=lambda **kwargs: native_calls.append(kwargs)
        or {"data": {"status": "ok", "id": "calendar-policy-ticket"}},
    ) == {"accepted": 1}
    assert len(browser_calls) == 1
    assert len(native_calls) == 1
    assert "Private title" not in browser_calls[0]["data"]
    assert native_calls[0]["json"]["body"] == "You have a new notification."
