from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from household_fixtures import household_with_owner

from app.api.notifications import get_my_notification, list_my_notifications
from app.config import get_settings
from app.db import get_engine, get_session_factory, initialize_database
from app.models import AuthSession, Child, NativePushSubscription, Notification
from app.models import NotificationDeliveryAttempt, PushSubscription, User
from app.models.calendar import CalendarEvent, CalendarEventGrant
from app.models.calendar import CalendarEventParticipant, CalendarMember
from app.models.calendar_alerts import CalendarNotificationLink, CalendarReminderPreference
from app.models.calendar_conflict_scan import CalendarConflictWitness
from app.models.enums import UserRole
from app.models.modules import HouseholdModuleAccess, UserModuleAccess
from app.services.calendar.alert_preferences import sync_preferences_from_compatibility
from app.services.calendar.alerts_due import run_calendar_due_pass_in_session
from app.services.modules import ModuleService
from app.services.native_push_delivery import process_pending_native_push_deliveries
from app.services.notification_preferences import get_user_notification_settings
from app.services.notification_preferences import update_user_notification_settings
from app.services.notification_push import process_pending_push_deliveries

from test_calendar_rolling_conflicts import _create, _recurrence, _write


GENERIC = {"title": "Family Manager", "body": "You have a new notification."}
WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")


def _local(day, hour: int, minute: int = 0) -> str:
    return datetime.combine(day, time(hour, minute)).isoformat(timespec="minutes")


@pytest.fixture
def conflict_delivery_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    database_url = f"sqlite:///{tmp_path / 'conflict-delivery-grants.db'}"
    env = {
        "APP_ENV": "test", "DATABASE_URL": database_url,
        "SECRET_KEY": "g" * 32, "SESSION_COOKIE_SECURE": "false",
        "PUSH_VAPID_PRIVATE_KEY": "offline-private-key",
        "NATIVE_PUSH_ENABLED": "true",
    }
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    for cached in (get_settings, get_engine, get_session_factory):
        cached.cache_clear()
    initialize_database(get_settings())
    factory, engine = get_session_factory(database_url), get_engine(database_url)
    scan_now = datetime.now(UTC).replace(microsecond=0)
    delivery_now = scan_now + timedelta(days=1)
    dns_calls: list[tuple[object, object]] = []

    def local_dns(host, port, *_args, **_kwargs):
        assert host == "fcm.googleapis.com"
        dns_calls.append((host, port))
        return [(2, 1, 6, "", ("93.184.216.34", 443))]
    monkeypatch.setattr("app.security.outbound_urls.socket.getaddrinfo", local_dns)
    try:
        with factory() as session:
            household = household_with_owner(session, name="Conflict grants", timezone="UTC")
            parent = session.get(User, household.owner_user_id)
            assert parent is not None
            child = Child(id=1, household_id=household.id, name="Alex", active=True)
            session.add(child)
            session.flush()
            user = User(
                id=parent.id + 1, household_id=household.id,
                email="alex-conflict@example.test", password_hash="unused",
                role=UserRole.CHILD, child_id=child.id, active=True,
            )
            session.add(user)
            session.flush()
            members = {
                "parent": CalendarMember(
                    id="11111111-1111-1111-1111-111111111111",
                    household_id=household.id, kind="parent", user_id=parent.id,
                    display_name="Parent", accent="#111111",
                ),
                "affected": CalendarMember(
                    id="22222222-2222-2222-2222-222222222222",
                    household_id=household.id, kind="child", child_id=child.id,
                    display_name="Alex", accent="#222222",
                ),
            }
            session.add_all(members.values())
            ModuleService().ensure_catalog(session)
            session.add_all((
                HouseholdModuleAccess(
                    household_id=household.id, module_key="calendar", enabled=True,
                ),
                UserModuleAccess(
                    user_id=user.id, module_key="calendar",
                    can_view=True, can_manage=False,
                ),
            ))
            settings = update_user_notification_settings(session, user.id, "calendar", {
                "browser_push_enabled": True, "native_push_enabled": True,
                "conflict_alerts": True, "quiet_hours_enabled": False,
            })
            preference = sync_preferences_from_compatibility(
                session, user=user, settings=settings
            )
            auth = AuthSession(
                user_id=user.id, token_hash="a" * 64,
                expires_at=scan_now + timedelta(days=370),
            )
            session.add(auth)
            session.flush()
            browser = PushSubscription(
                user_id=user.id,
                endpoint="https://fcm.googleapis.com/fcm/send/offline",
                p256dh="p", auth="a", device_label="browser", enabled=True,
                last_seen_at=scan_now,
            )
            native = NativePushSubscription(
                user_id=user.id, household_id=household.id, session_id=auth.id,
                token="ExpoPushToken[conflict_grants_fixture]",
                platform="android", enabled=True, last_seen_at=scan_now,
            )
            session.add_all((browser, native))
            session.flush()
            series_day = scan_now.date() - timedelta(days=2)
            collision_day = series_day + timedelta(weeks=13)
            one_off = _create(session, parent, _write(
                members, title="Private specialist appointment",
                start=_local(collision_day, 10, 30), end=_local(collision_day, 11),
            ))
            weekly = _create(session, parent, _write(
                members, title="Private weekly routine",
                start=_local(series_day, 10), end=_local(series_day, 11),
                recurrence=_recurrence(weekdays=[WEEKDAYS[series_day.weekday()]]),
            ))
            session.commit()
            counts = run_calendar_due_pass_in_session(session, now=scan_now, limit=100)
            assert counts["conflict_queued"] == 1
            session.commit()

            notices = list(session.scalars(select(Notification)).all())
            assert [(row.module_key, row.category) for row in notices] == [("calendar", "calendar_conflict")]
            notice = notices[0]
            link = session.get(CalendarNotificationLink, notice.id)
            witness = session.scalar(select(CalendarConflictWitness).where(
                CalendarConflictWitness.notification_id == notice.id
            ))
            attempts = list(session.scalars(select(NotificationDeliveryAttempt).where(
                NotificationDeliveryAttempt.notification_id == notice.id
            )))
            assert link is not None and witness is not None
            assert witness.disposition == "notified"
            assert {witness.left_event_id, witness.right_event_id} == {one_off.id, weekly.id}
            keys_by_event = {
                witness.left_event_id: witness.left_occurrence_key,
                witness.right_event_id: witness.right_occurrence_key,
            }
            assert link.event_id in keys_by_event
            assert link.original_occurrence_key == (
                keys_by_event[link.event_id] if link.event_id == weekly.id else None
            )
            assert {row.status for row in attempts} == {"pending"}
            assert {row.channel for row in attempts} == {f"push:{browser.id}", f"native:{native.id}"}
            assert notice.expires_at is not None
            expiry = notice.expires_at.replace(tzinfo=notice.expires_at.tzinfo or UTC)
            assert delivery_now < expiry
            seed = {
                "factory": factory, "household_id": household.id,
                "user_id": user.id, "member_id": members["affected"].id,
                "notification_id": notice.id,
                "event_ids": {one_off.id, weekly.id},
                "private_titles": {one_off.title, weekly.title},
                "auth_session_id": auth.id,
                "delivery_now": delivery_now, "dns_calls": dns_calls,
            }
        yield seed
    finally:
        engine.dispose()
        for cached in (get_settings, get_engine, get_session_factory):
            cached.cache_clear()


def _assert_inbox_visible(session, seed) -> None:
    user = session.get(User, seed["user_id"])
    assert user is not None
    inbox = list_my_notifications(unread=0, limit=50, session=session, user=user)
    unread = list_my_notifications(unread=1, limit=50, session=session, user=user)
    assert inbox.unread_count == unread.unread_count == 1
    assert [row.id for row in inbox.items] == [seed["notification_id"]]
    assert [row.id for row in unread.items] == [seed["notification_id"]]
    opened = get_my_notification(
        notification_id=seed["notification_id"], session=session, user=user
    )
    assert (opened.module_key, opened.category) == ("calendar", "calendar_conflict")
    assert opened.link_metadata["notification_id"] == seed["notification_id"]
    assert opened.link_metadata["link"]["event_id"] in seed["event_ids"]
    assert opened.link_url.startswith("/chore/calendar?event=")


def _attempt_states(session, seed) -> dict[str, tuple[str, str]]:
    return {
        row.channel.split(":", 1)[0]: (row.status, row.error_message)
        for row in session.scalars(select(NotificationDeliveryAttempt).where(
            NotificationDeliveryAttempt.notification_id == seed["notification_id"]
        ))
    }


def _native_policy_disabled(seed) -> str:
    return json.dumps({
        "reason": "policy_disabled", "receipts": 0, "sends": 1,
        "session_id": seed["auth_session_id"],
    }, sort_keys=True)


def _assert_link_current(session, seed) -> None:
    link = session.get(CalendarNotificationLink, seed["notification_id"])
    assert link is not None
    assert (link.invalidated_at, link.invalidation_reason) == (None, "")


def _probe_revoked_list(seed, *, unread: int) -> None:
    with seed["factory"]() as session:
        user = session.get(User, seed["user_id"])
        assert user is not None
        response = list_my_notifications(
            unread=unread, limit=50, session=session, user=user
        )
        assert response.items == []
        assert response.unread_count == 0
        session.rollback()


def _probe_revoked_open(seed) -> None:
    with seed["factory"]() as session:
        user = session.get(User, seed["user_id"])
        assert user is not None
        with pytest.raises(HTTPException) as exc:
            get_my_notification(
                notification_id=seed["notification_id"], session=session, user=user
            )
        assert (exc.value.status_code, exc.value.detail) == (
            404, "Notification not found.",
        )
        session.rollback()


def _run_worker(worker, *, seed, sender, receipt_reader) -> dict[str, int]:
    if worker == "browser":
        return process_pending_push_deliveries(
            now=seed["delivery_now"], sender=sender
        )
    return process_pending_native_push_deliveries(
        now=seed["delivery_now"], sender=sender,
        receipt_reader=receipt_reader,
    )


def test_authorized_conflict_reaches_both_real_workers_with_generic_payload(
    conflict_delivery_db,
) -> None:
    seed = conflict_delivery_db
    with seed["factory"]() as session:
        _assert_inbox_visible(session, seed)
        preference = session.get(CalendarReminderPreference, seed["user_id"])
        settings = get_user_notification_settings(session, seed["user_id"])["calendar"]
        assert preference is not None and preference.conflict_alerts
        assert preference.browser_push_state == preference.native_push_state == "enabled"
        assert settings["browser_push_enabled"] and settings["native_push_enabled"]
    browser_calls: list[dict] = []
    native_calls: list[dict] = []

    def browser_sender(**kwargs):
        browser_calls.append(kwargs)
        return SimpleNamespace(status_code=201)

    def native_sender(**kwargs):
        native_calls.append(kwargs)
        return {"data": {"status": "ok", "id": "conflict-ticket"}}

    def no_receipts(**_kwargs):
        raise AssertionError("A newly accepted send must not request receipts.")
    assert process_pending_push_deliveries(
        now=seed["delivery_now"], sender=browser_sender
    ) == {"sent": 1}
    assert process_pending_native_push_deliveries(
        now=seed["delivery_now"], sender=native_sender, receipt_reader=no_receipts
    ) == {"accepted": 1}
    assert len(browser_calls) == len(native_calls) == 1
    browser_payload = json.loads(browser_calls[0]["data"])
    native_payload = native_calls[0]["json"]
    assert browser_payload == {**GENERIC, "data": {
        "notification_id": seed["notification_id"], "module_key": "calendar",
    }}
    assert {key: native_payload[key] for key in GENERIC} == GENERIC
    assert native_payload["data"] == {"notification_id": seed["notification_id"]}
    serialized = json.dumps([browser_payload, native_payload])
    assert all(title not in serialized for title in seed["private_titles"])
    assert seed["dns_calls"] == [("fcm.googleapis.com", 443)]
    with seed["factory"]() as session:
        statuses = {
            row.channel.split(":", 1)[0]: row.status
            for row in session.scalars(select(NotificationDeliveryAttempt).where(
                NotificationDeliveryAttempt.notification_id == seed["notification_id"]
            ))
        }
        assert statuses == {"push": "sent", "native": "accepted"}


@pytest.mark.parametrize("revocation", ["module_view", "counterpart_access"])
@pytest.mark.parametrize("worker", ["browser", "native"])
def test_revoked_conflict_is_disabled_and_opaque_to_inbox(
    conflict_delivery_db, revocation: str, worker: str
) -> None:
    seed = conflict_delivery_db
    counterpart_id = None
    with seed["factory"]() as session:
        _assert_inbox_visible(session, seed)
        if revocation == "module_view":
            access = session.get(UserModuleAccess, (seed["user_id"], "calendar"))
            assert access is not None and access.can_view and not access.can_manage
            access.can_view = False
        else:
            link = session.get(CalendarNotificationLink, seed["notification_id"])
            assert link is not None
            counterpart_id = next(
                event_id for event_id in seed["event_ids"] if event_id != link.event_id
            )
            keys = {
                "event_id": counterpart_id, "member_id": seed["member_id"],
                "household_id": seed["household_id"],
            }
            grant = session.get(CalendarEventGrant, keys)
            participant = session.get(CalendarEventParticipant, keys)
            assert grant is not None and participant is not None
            session.delete(grant)
            session.delete(participant)
        session.commit()

    # Each read surface independently rejects the current grants. Its helper
    # flushes Calendar invalidation, so roll it back in a fresh session.
    _probe_revoked_list(seed, unread=0)
    _probe_revoked_list(seed, unread=1)
    _probe_revoked_open(seed)
    with seed["factory"]() as session:
        states = _attempt_states(session, seed)
        assert {
            channel: state for channel, (state, _reason) in states.items()
        } == {"push": "pending", "native": "pending"}
        _assert_link_current(session, seed)

    sender_calls: list[dict] = []
    receipt_calls: list[dict] = []

    def forbidden_sender(**kwargs):
        sender_calls.append(kwargs)
        raise AssertionError("Revoked conflict reached a provider sender.")

    def forbidden_receipt_reader(**kwargs):
        receipt_calls.append(kwargs)
        raise AssertionError("Revoked conflict requested a provider receipt.")

    first_result = _run_worker(
        worker, seed=seed, sender=forbidden_sender,
        receipt_reader=forbidden_receipt_reader,
    )
    if worker == "native" and revocation == "counterpart_access":
        assert first_result == {}
    else:
        assert first_result == {"disabled": 1}

    native_module_first = worker == "native" and revocation == "module_view"
    with seed["factory"]() as session:
        if native_module_first:
            assert _attempt_states(session, seed) == {
                "push": ("pending", "attempts=0"),
                "native": ("disabled", _native_policy_disabled(seed)),
            }
            _assert_link_current(session, seed)
        else:
            assert _attempt_states(session, seed) == {
                "push": ("disabled", "policy_disabled"),
                "native": ("disabled", "policy_disabled"),
            }
            link = session.get(CalendarNotificationLink, seed["notification_id"])
            assert link is not None
            assert link.invalidated_at is not None
            assert link.invalidation_reason == "conflict_no_longer_authorized"

    second_worker = "native" if worker == "browser" else "browser"
    second_result = _run_worker(
        second_worker, seed=seed, sender=forbidden_sender,
        receipt_reader=forbidden_receipt_reader,
    )
    assert second_result == ({"disabled": 1} if native_module_first else {})
    assert sender_calls == receipt_calls == []
    assert seed["dns_calls"] == []

    with seed["factory"]() as session:
        user = session.get(User, seed["user_id"])
        assert user is not None
        expected_native_reason = (
            _native_policy_disabled(seed) if native_module_first
            else "policy_disabled"
        )
        assert _attempt_states(session, seed) == {
            "push": ("disabled", "policy_disabled"),
            "native": ("disabled", expected_native_reason),
        }
        module_access = session.get(UserModuleAccess, (seed["user_id"], "calendar"))
        grant_event_ids = set(session.scalars(select(CalendarEventGrant.event_id).where(
            CalendarEventGrant.event_id.in_(seed["event_ids"]),
            CalendarEventGrant.member_id == seed["member_id"],
        )))
        participant_event_ids = set(session.scalars(select(
            CalendarEventParticipant.event_id
        ).where(
            CalendarEventParticipant.event_id.in_(seed["event_ids"]),
            CalendarEventParticipant.member_id == seed["member_id"],
        )))
        if revocation == "module_view":
            assert module_access is not None and not module_access.can_view
            assert grant_event_ids == participant_event_ids == seed["event_ids"]
        else:
            assert module_access is not None and module_access.can_view
            remaining_event_ids = seed["event_ids"] - {counterpart_id}
            assert grant_event_ids == participant_event_ids == remaining_event_ids
        assert session.scalar(select(func.count()).select_from(CalendarEvent).where(
            CalendarEvent.id.in_(seed["event_ids"]))) == 2
        notice = session.get(Notification, seed["notification_id"])
        assert notice is not None and notice.in_app_visible
        assert (notice.module_key, notice.category) == ("calendar", "calendar_conflict")
        inbox = list_my_notifications(unread=0, limit=50, session=session, user=user)
        unread = list_my_notifications(unread=1, limit=50, session=session, user=user)
        assert inbox.items == unread.items == []
        assert inbox.unread_count == unread.unread_count == 0
        with pytest.raises(HTTPException) as exc:
            get_my_notification(
                notification_id=seed["notification_id"], session=session, user=user
            )
        assert (exc.value.status_code, exc.value.detail) == (
            404, "Notification not found.",
        )
        link = session.get(CalendarNotificationLink, seed["notification_id"])
        witness = session.scalar(select(CalendarConflictWitness).where(
            CalendarConflictWitness.notification_id == seed["notification_id"]
        ))
        assert link is not None
        assert link.invalidated_at is not None
        assert link.invalidation_reason == "conflict_no_longer_authorized"
        assert witness is not None and witness.disposition == "notified"
