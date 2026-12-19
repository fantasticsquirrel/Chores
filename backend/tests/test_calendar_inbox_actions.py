from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from household_fixtures import household_with_owner

from app.api.calendar_alerts import dismiss_reminder, snooze_reminder
from app.api.notifications import get_my_notification, list_my_notifications
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.main import app
from app.models.calendar import CalendarEvent, CalendarEventParticipant, CalendarMember
from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderMute,
    CalendarReminderTrigger,
)
from app.models.enums import UserRole
from app.models.identity import User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification
from app.schemas.calendar_alerts import CalendarReminderDismiss, CalendarReminderSnooze
from app.security import hash_password
from app.security.csrf import CSRF_HEADER_NAME
from app.services.calendar.alert_authorization import authorized_link_metadata
from app.services.calendar.alert_preferences import get_or_create_preferences
from app.services.calendar.inbox_reminders import authorized_inbox_reminders
from app.services.modules import ModuleService


def _configure(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'calendar-inbox.db'}")
    monkeypatch.setenv("SECRET_KEY", "a" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()


def _event(
    session,
    *,
    household_id: int,
    member_id: str,
    event_id: str,
    now: datetime,
    recurring: bool = True,
    status: str = "confirmed",
) -> CalendarEvent:
    row = CalendarEvent(
        id=event_id,
        household_id=household_id,
        created_by_member_id=member_id,
        organizer_member_id=member_id,
        scope="family",
        title="Synthetic calendar item",
        status=status,
        busy_mode="busy",
        all_day=False,
        start_local=(now + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M"),
        end_local=(now + timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M"),
        timezone="UTC",
        start_utc=now + timedelta(hours=1),
        end_utc=now + timedelta(hours=2),
        recurrence_json='{"frequency":"daily"}' if recurring else None,
        screen_mode="hidden",
        version=3,
    )
    session.add(row)
    session.flush()
    return row


def _queued_notification(
    session,
    *,
    user: User,
    event: CalendarEvent,
    preference_version: int,
    now: datetime,
    suffix: str,
    trigger_expiry: datetime | None = None,
) -> tuple[int, str]:
    notification = Notification(
        household_id=user.household_id,
        user_id=user.id,
        module_key="calendar",
        category="upcoming",
        severity="info",
        title="Upcoming calendar item",
        body="Synthetic calendar item is coming up.",
        link_url="https://attacker.invalid/ignored",
        expires_at=now + timedelta(hours=3),
        dedup_key=f"calendar-inbox-{suffix}",
        in_app_visible=True,
    )
    session.add(notification)
    session.flush()
    trigger = CalendarReminderTrigger(
        id=f"00000000-0000-0000-0000-{suffix:0>12}",
        household_id=user.household_id,
        user_id=user.id,
        event_id=event.id,
        kind="upcoming",
        channels_json='["in_app"]',
        logical_key=f"calendar:inbox:{suffix}",
        due_at=now - timedelta(minutes=1),
        expires_at=trigger_expiry or now + timedelta(hours=2),
        event_version=event.version,
        rule_revision=preference_version,
        state="queued",
        notification_id=notification.id,
    )
    session.add_all(
        [
            trigger,
            CalendarNotificationLink(
                notification_id=notification.id,
                household_id=user.household_id,
                user_id=user.id,
                target_kind="calendar_event",
                event_id=event.id,
            ),
        ]
    )
    session.flush()
    return notification.id, trigger.id


def _seed() -> dict[str, int | str]:
    settings = get_settings()
    initialize_database(settings)
    session_factory = get_session_factory(settings.database_url)
    now = datetime.now(UTC).replace(microsecond=0)
    with session_factory() as session:
        household = household_with_owner(session, name="Inbox home", timezone="UTC")
        owner = session.get(User, household.owner_user_id)
        assert owner is not None
        owner.email = "inbox-owner@example.test"
        owner.password_hash = hash_password("password123")
        ModuleService().ensure_catalog(session)
        session.add(
            HouseholdModuleAccess(
                household_id=household.id, module_key="calendar", enabled=True
            )
        )
        member = CalendarMember(
            id="11111111-1111-1111-1111-111111111111",
            household_id=household.id,
            kind="parent",
            user_id=owner.id,
            display_name="Owner",
            accent="#123456",
        )
        session.add(member)
        session.flush()
        preference = get_or_create_preferences(session, user=owner)
        action_event = _event(
            session,
            household_id=household.id,
            member_id=member.id,
            event_id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
            now=now,
        )
        first_notification, first_trigger = _queued_notification(
            session,
            user=owner,
            event=action_event,
            preference_version=preference.version,
            now=now,
            suffix="1",
        )
        second_notification, second_trigger = _queued_notification(
            session,
            user=owner,
            event=action_event,
            preference_version=preference.version,
            now=now,
            suffix="2",
        )
        expired_event = _event(
            session,
            household_id=household.id,
            member_id=member.id,
            event_id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
            now=now,
        )
        expired_notification, expired_trigger = _queued_notification(
            session,
            user=owner,
            event=expired_event,
            preference_version=preference.version,
            now=now,
            suffix="3",
            trigger_expiry=now - timedelta(seconds=1),
        )
        muted_event = _event(
            session,
            household_id=household.id,
            member_id=member.id,
            event_id="cccccccc-cccc-cccc-cccc-cccccccccccc",
            now=now,
        )
        muted_notification, muted_trigger = _queued_notification(
            session,
            user=owner,
            event=muted_event,
            preference_version=preference.version,
            now=now,
            suffix="4",
        )
        session.add(
            CalendarReminderMute(
                household_id=household.id, user_id=owner.id, event_id=muted_event.id
            )
        )
        stale_event = _event(
            session,
            household_id=household.id,
            member_id=member.id,
            event_id="eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
            now=now,
        )
        stale_notification, stale_trigger = _queued_notification(
            session,
            user=owner,
            event=stale_event,
            preference_version=preference.version,
            now=now,
            suffix="6",
        )
        stale_event.version += 1
        declined_event = _event(
            session,
            household_id=household.id,
            member_id=member.id,
            event_id="ffffffff-ffff-ffff-ffff-ffffffffffff",
            now=now,
        )
        declined_notification, declined_trigger = _queued_notification(
            session,
            user=owner,
            event=declined_event,
            preference_version=preference.version,
            now=now,
            suffix="7",
        )
        session.add(
            CalendarEventParticipant(
                event_id=declined_event.id,
                member_id=member.id,
                household_id=household.id,
                role="required",
                response="declined",
            )
        )
        former_organizer = User(
            id=999,
            household_id=household.id,
            email="former-organizer@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            active=True,
        )
        session.add(former_organizer)
        session.flush()
        revoked_member = CalendarMember(
            id="22222222-2222-2222-2222-222222222222",
            household_id=household.id,
            kind="parent",
            user_id=former_organizer.id,
            child_id=None,
            display_name="Former organizer",
            accent="#654321",
        )
        session.add(revoked_member)
        session.flush()
        revoked_event = _event(
            session,
            household_id=household.id,
            member_id=revoked_member.id,
            event_id="99999999-9999-9999-9999-999999999999",
            now=now,
        )
        revoked_participant = CalendarEventParticipant(
            event_id=revoked_event.id,
            member_id=member.id,
            household_id=household.id,
            role="follower",
            response="going",
        )
        session.add(revoked_participant)
        session.flush()
        revoked_notification, revoked_trigger = _queued_notification(
            session,
            user=owner,
            event=revoked_event,
            preference_version=preference.version,
            now=now,
            suffix="8",
        )
        session.delete(revoked_participant)
        cancelled_event = _event(
            session,
            household_id=household.id,
            member_id=member.id,
            event_id="dddddddd-dddd-dddd-dddd-dddddddddddd",
            now=now,
            status="cancelled",
        )
        cancelled_notification, _ = _queued_notification(
            session,
            user=owner,
            event=cancelled_event,
            preference_version=preference.version,
            now=now,
            suffix="5",
        )
        chores = Notification(
            household_id=household.id,
            user_id=owner.id,
            module_key="chores",
            category="general",
            title="Chore notice",
            body="Existing notification",
            link_url="/chore/board",
            in_app_visible=True,
        )
        session.add(chores)

        other_household = household_with_owner(session, name="Other home", timezone="UTC")
        other = session.get(User, other_household.owner_user_id)
        assert other is not None
        other.email = "other-owner@example.test"
        other.password_hash = hash_password("password123")
        session.add(
            HouseholdModuleAccess(
                household_id=other_household.id,
                module_key="calendar",
                enabled=True,
            )
        )
        session.commit()
        return {
            "owner_id": owner.id,
            "first_notification": first_notification,
            "first_trigger": first_trigger,
            "second_notification": second_notification,
            "second_trigger": second_trigger,
            "expired_notification": expired_notification,
            "expired_trigger": expired_trigger,
            "muted_notification": muted_notification,
            "muted_trigger": muted_trigger,
            "cancelled_notification": cancelled_notification,
            "stale_notification": stale_notification,
            "stale_trigger": stale_trigger,
            "declined_notification": declined_notification,
            "declined_trigger": declined_trigger,
            "revoked_notification": revoked_notification,
            "revoked_trigger": revoked_trigger,
        }


def _login(client: TestClient, email: str) -> str:
    response = client.post(
        "/chore-api/auth/login",
        json={"email": email, "password": "password123"},
    )
    assert response.status_code == 200
    return response.json()["csrf_token"]


def test_batch_enrichment_fails_closed_for_stale_or_mismatched_rows(
    tmp_path: Path, monkeypatch
) -> None:
    _configure(tmp_path, monkeypatch)
    seed = _seed()
    session_factory = get_session_factory(get_settings().database_url)
    with session_factory() as session:
        owner = session.get(User, seed["owner_id"])
        assert owner is not None
        notifications = [
            session.get(Notification, seed["first_notification"]),
            session.get(Notification, seed["expired_notification"]),
            session.get(Notification, seed["muted_notification"]),
        ]
        assert all(notifications)
        rows = [row for row in notifications if row is not None]
        authorized = {
            row.id: authorized_link_metadata(session, notification=row, user=owner)
            for row in rows
        }
        assert authorized[seed["expired_notification"]] is None
        assert authorized[seed["muted_notification"]] is None
        first_metadata = authorized[seed["first_notification"]]
        assert first_metadata is not None
        metadata = {seed["first_notification"]: first_metadata[0]}
        for row in rows[1:]:
            link = session.get(CalendarNotificationLink, row.id)
            assert link is not None and link.event_id is not None
            metadata[row.id] = {
                "notification_id": row.id,
                "module_key": "calendar",
                "link": {"kind": "calendar_event", "event_id": link.event_id},
            }
        reminders = authorized_inbox_reminders(
            session,
            notifications=rows,
            user=owner,
            link_metadata_by_id=metadata,
        )
        assert set(reminders) == {seed["first_notification"]}

        mismatched = {
            **metadata,
            seed["first_notification"]: {
                **metadata[seed["first_notification"]],
                "notification_id": seed["second_notification"],
            },
        }
        assert authorized_inbox_reminders(
            session,
            notifications=rows,
            user=owner,
            link_metadata_by_id=mismatched,
        ) == {}

        event = session.get(
            CalendarEvent, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        )
        assert event is not None
        event.version += 1
        session.flush()
        assert authorized_inbox_reminders(
            session,
            notifications=rows,
            user=owner,
            link_metadata_by_id=metadata,
        ) == {}


def test_serialized_ids_drive_snooze_and_dismiss_without_exposing_stale_rows(
    tmp_path: Path, monkeypatch
) -> None:
    _configure(tmp_path, monkeypatch)
    seed = _seed()
    session_factory = get_session_factory(get_settings().database_url)
    with session_factory() as session:
        owner = session.get(User, seed["owner_id"])
        assert owner is not None
        inbox = list_my_notifications(
            unread=0, limit=50, session=session, user=owner
        )
        items = {item.id: item for item in inbox.items}
        first_metadata = items[seed["first_notification"]].link_metadata
        assert first_metadata is not None
        first_reminder = first_metadata["reminder"]
        assert first_reminder["id"] == seed["first_trigger"]
        assert first_reminder["expires_at"].endswith("Z")
        assert first_reminder["series"] is True
        denied_notifications = {
            seed["expired_notification"],
            seed["muted_notification"],
            seed["cancelled_notification"],
            seed["stale_notification"],
            seed["declined_notification"],
            seed["revoked_notification"],
        }
        assert denied_notifications.isdisjoint(items)
        assert inbox.unread_count == 3
        for notification_id in denied_notifications:
            with pytest.raises(HTTPException) as unavailable:
                get_my_notification(
                    int(notification_id), session=session, user=owner
                )
            assert unavailable.value.status_code == 404

        denied_triggers = {
            seed["expired_trigger"],
            seed["muted_trigger"],
            seed["stale_trigger"],
            seed["declined_trigger"],
            seed["revoked_trigger"],
        }
        for index, trigger_id in enumerate(denied_triggers):
            with pytest.raises(HTTPException) as unavailable:
                dismiss_reminder(
                    CalendarReminderDismiss(
                        operation_id=f"denied-direct-{index}", mute_series=False
                    ),
                    reminder_id=str(trigger_id),
                    session=session,
                    user=owner,
                )
            assert unavailable.value.status_code == 404

        detail = get_my_notification(
            int(seed["second_notification"]), session=session, user=owner
        )
        assert detail.link_metadata is not None
        second_reminder = detail.link_metadata["reminder"]
        snoozed = snooze_reminder(
            CalendarReminderSnooze(
                operation_id="direct-snooze",
                until=datetime.now(UTC) + timedelta(minutes=5),
            ),
            reminder_id=str(first_reminder["id"]),
            session=session,
            user=owner,
        )
        assert snoozed["result"]["state"] == "scheduled"
        with pytest.raises(HTTPException) as unavailable:
            get_my_notification(
                int(seed["first_notification"]), session=session, user=owner
            )
        assert unavailable.value.status_code == 404

        dismissed = dismiss_reminder(
            CalendarReminderDismiss(
                operation_id="direct-dismiss", mute_series=False
            ),
            reminder_id=str(second_reminder["id"]),
            session=session,
            user=owner,
        )
        assert dismissed["result"]["state"] == "dismissed"


def test_authenticated_inbox_exposes_only_current_actionable_reminders(
    tmp_path: Path, monkeypatch
) -> None:
    _configure(tmp_path, monkeypatch)
    seed = _seed()
    with TestClient(app) as client:
        csrf = _login(client, "inbox-owner@example.test")
        response = client.get("/chore-api/notifications")
        assert response.status_code == 200
        items = {item["id"]: item for item in response.json()["items"]}

        first = items[seed["first_notification"]]
        reminder = first["link_metadata"]["reminder"]
        assert reminder["id"] == seed["first_trigger"]
        assert reminder["expires_at"].endswith("Z")
        assert reminder["series"] is True
        assert first["link_url"].startswith("/chore/calendar?event=")
        denied_notifications = {
            seed["expired_notification"],
            seed["muted_notification"],
            seed["cancelled_notification"],
            seed["stale_notification"],
            seed["declined_notification"],
            seed["revoked_notification"],
        }
        assert denied_notifications.isdisjoint(items)
        assert response.json()["unread_count"] == 3
        chores = next(item for item in items.values() if item["module_key"] == "chores")
        assert chores["link_metadata"] is None

        detail = client.get(f"/chore-api/notifications/{seed['second_notification']}")
        assert detail.status_code == 200
        second_reminder = detail.json()["link_metadata"]["reminder"]
        assert second_reminder["id"] == seed["second_trigger"]

        snoozed = client.post(
            f"/chore-api/calendar/reminders/{reminder['id']}/snooze",
            headers={CSRF_HEADER_NAME: csrf},
            json={
                "operation_id": "inbox-snooze",
                "until": (datetime.now(UTC) + timedelta(minutes=5)).isoformat(),
            },
        )
        assert snoozed.status_code == 200
        assert client.get(
            f"/chore-api/notifications/{seed['first_notification']}"
        ).status_code == 404

        dismissed = client.post(
            f"/chore-api/calendar/reminders/{second_reminder['id']}/dismiss",
            headers={CSRF_HEADER_NAME: csrf},
            json={"operation_id": "inbox-dismiss", "mute_series": False},
        )
        assert dismissed.status_code == 200

        for notification_id in denied_notifications:
            assert client.get(
                f"/chore-api/notifications/{notification_id}"
            ).status_code == 404
        for index, trigger_id in enumerate(
            (
                seed["expired_trigger"],
                seed["muted_trigger"],
                seed["stale_trigger"],
                seed["declined_trigger"],
                seed["revoked_trigger"],
            )
        ):
            denied = client.post(
                f"/chore-api/calendar/reminders/{trigger_id}/dismiss",
                headers={CSRF_HEADER_NAME: csrf},
                json={
                    "operation_id": f"denied-http-{index}",
                    "mute_series": False,
                },
            )
            assert denied.status_code == 404


def test_reminder_ids_remain_scoped_to_the_authenticated_household(
    tmp_path: Path, monkeypatch
) -> None:
    _configure(tmp_path, monkeypatch)
    seed = _seed()
    with TestClient(app) as client:
        csrf = _login(client, "other-owner@example.test")
        assert client.get(
            f"/chore-api/notifications/{seed['first_notification']}"
        ).status_code == 404
        denied = client.post(
            f"/chore-api/calendar/reminders/{seed['first_trigger']}/dismiss",
            headers={CSRF_HEADER_NAME: csrf},
            json={"operation_id": "foreign-dismiss", "mute_series": False},
        )
        assert denied.status_code == 404
