from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import re

from fastapi import HTTPException, Request, Response
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db import Base, _apply_sqlite_pragmas
from app.api.direct_alerts import _DirectAlertContext, direct_alert_snapshot
from app.models import ALL_MODELS
from app.models.calendar import CalendarEvent, CalendarMember
from app.models.calendar_alerts import (
    CalendarNotificationLink,
    CalendarReminderPreference,
    CalendarReminderTrigger,
)
from app.models.enums import UserRole
from app.models.identity import AuthSession, Household, User
from app.models.modules import HouseholdModuleAccess
from app.models.notifications import Notification, NotificationPreference
from app.services.direct_alerts import build_direct_alert_snapshot, direct_alert_key
from app.services.modules import ModuleService

_ = ALL_MODELS

NOW = datetime(2026, 12, 23, 12, tzinfo=UTC)
HEX_64 = re.compile(r"^[0-9a-f]{64}$")


def _session(tmp_path: Path) -> Session:
    engine = create_engine(f"sqlite:///{tmp_path / 'direct-alerts.db'}", future=True)
    from sqlalchemy import event as sqlalchemy_event

    sqlalchemy_event.listen(engine, "connect", _apply_sqlite_pragmas)
    Base.metadata.create_all(engine)
    return Session(engine, autoflush=False, expire_on_commit=False)


def _seed(session: Session) -> tuple[User, AuthSession, CalendarEvent]:
    household = Household(
        id=1,
        name="Home",
        timezone="UTC",
        owner_user_id=1,
        created_at=NOW - timedelta(days=30),
    )
    user = User(
        id=1,
        household_id=1,
        email="owner@example.test",
        password_hash="unused",
        role=UserRole.PARENT_ADMIN,
        active=True,
        created_at=NOW - timedelta(days=30),
    )
    session.add(household)
    session.flush()
    session.add(user)
    session.flush()
    ModuleService().ensure_catalog(session)
    session.add(
        HouseholdModuleAccess(
            household_id=1,
            module_key="calendar",
            enabled=True,
            created_at=NOW - timedelta(days=3),
        )
    )
    member = CalendarMember(
        id="11111111-1111-1111-1111-111111111111",
        household_id=1,
        kind="parent",
        user_id=1,
        child_id=None,
        display_name="Owner",
        accent="#123456",
        created_at=NOW - timedelta(days=3),
        updated_at=NOW - timedelta(days=3),
    )
    session.add(member)
    session.flush()
    event = CalendarEvent(
        id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        household_id=1,
        created_by_member_id=member.id,
        organizer_member_id=member.id,
        scope="family",
        title="Private calendar title",
        status="confirmed",
        busy_mode="busy",
        all_day=False,
        start_local="2026-12-23T14:00",
        end_local="2026-12-23T15:00",
        timezone="UTC",
        start_utc=NOW + timedelta(hours=2),
        end_utc=NOW + timedelta(hours=3),
        reminder_rules_json="[]",
        tags_json="[]",
        version=3,
        screen_mode="hidden",
        created_at=NOW - timedelta(days=2),
        updated_at=NOW - timedelta(hours=1),
    )
    session.add(event)
    opt_in_at = NOW - timedelta(hours=2)
    session.add(
        CalendarReminderPreference(
            user_id=1,
            household_id=1,
            version=4,
            default_timed_rules_json="[]",
            default_all_day_rules_json="[]",
            categories_json="[]",
            invitations=True,
            upcoming=True,
            request_decisions=True,
            changes=True,
            cancellations=True,
            conflict_alerts=True,
            morning_digest=False,
            weekly_digest=False,
            quiet_enabled=False,
            quiet_start="21:00",
            quiet_end="07:00",
            quiet_timezone="UTC",
            browser_push_state="disabled",
            native_push_state="enabled",
            created_at=opt_in_at,
            updated_at=opt_in_at,
        )
    )
    calendar_settings = {
        "in_app_enabled": True,
        "native_push_enabled": True,
        "browser_push_enabled": False,
        "invitations": True,
        "upcoming": True,
        "request_decisions": True,
        "changes": True,
        "cancellations": True,
        "conflict_alerts": True,
        "morning_digest": False,
        "weekly_digest": False,
        "quiet_hours_enabled": False,
        "quiet_hours_start": "21:00",
        "quiet_hours_end": "07:00",
        "quiet_hours_timezone": "UTC",
    }
    session.add_all(
        [
            NotificationPreference(
                user_id=1,
                module_key="calendar",
                settings_json=json.dumps(calendar_settings),
                updated_at=opt_in_at,
            ),
            NotificationPreference(
                user_id=1,
                module_key="chores",
                settings_json=json.dumps(
                    {
                        "in_app_enabled": True,
                        "push_enabled": True,
                        "approval_notifications_enabled": True,
                        "due_soon_enabled": False,
                    }
                ),
                updated_at=opt_in_at,
            ),
        ]
    )
    auth_session = AuthSession(
        id=9,
        user_id=1,
        session_generation=0,
        token_hash="a" * 64,
        expires_at=NOW + timedelta(hours=10),
        revoked_at=None,
        created_at=NOW - timedelta(hours=1),
    )
    session.add(auth_session)
    session.flush()
    return user, auth_session, event


def _notification(
    session: Session,
    *,
    module: str,
    category: str,
    created_at: datetime,
    read: bool = False,
) -> Notification:
    row = Notification(
        household_id=1,
        user_id=1,
        module_key=module,
        category=category,
        severity="info",
        title="must never leave the server",
        body="private body",
        link_url="/private",
        read_at=created_at if read else None,
        expires_at=NOW + timedelta(hours=4),
        dedup_key=None,
        in_app_visible=True,
        created_at=created_at,
    )
    session.add(row)
    session.flush()
    return row


def test_snapshot_projects_only_current_native_authorized_alerts_and_deduplicates_quiet_replica(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path)
    try:
        user, auth_session, event = _seed(session)
        queued_notice = _notification(
            session,
            module="calendar",
            category="upcoming",
            created_at=NOW - timedelta(minutes=10),
        )
        session.add(
            CalendarNotificationLink(
                notification_id=queued_notice.id,
                household_id=1,
                user_id=1,
                target_kind="calendar_event",
                event_id=event.id,
                created_at=NOW - timedelta(minutes=10),
            )
        )
        root = CalendarReminderTrigger(
            id="22222222-2222-2222-2222-222222222222",
            household_id=1,
            user_id=1,
            event_id=event.id,
            kind="upcoming",
            channels_json='["in_app","native_push"]',
            logical_key="calendar:root-stable-identity",
            due_at=NOW - timedelta(minutes=10),
            expires_at=NOW + timedelta(hours=2),
            event_version=3,
            rule_revision=4,
            state="queued",
            notification_id=queued_notice.id,
            created_at=NOW - timedelta(hours=1),
        )
        session.add(root)
        session.flush()
        quiet = CalendarReminderTrigger(
            id="33333333-3333-3333-3333-333333333333",
            household_id=1,
            user_id=1,
            event_id=event.id,
            kind="upcoming",
            channels_json='["native_push"]',
            logical_key=f"calendar:quiet:{root.id}:opaque",
            due_at=NOW + timedelta(minutes=20),
            expires_at=root.expires_at,
            event_version=3,
            rule_revision=4,
            state="scheduled",
            created_at=NOW,
        )
        non_native = CalendarReminderTrigger(
            id="44444444-4444-4444-4444-444444444444",
            household_id=1,
            user_id=1,
            event_id=event.id,
            kind="upcoming",
            channels_json='["in_app"]',
            logical_key="calendar:never-native",
            due_at=NOW + timedelta(minutes=5),
            expires_at=NOW + timedelta(hours=1),
            event_version=3,
            rule_revision=4,
            state="scheduled",
            created_at=NOW,
        )
        session.add_all([quiet, non_native])

        fresh_calendar = _notification(
            session,
            module="calendar",
            category="calendar_change",
            created_at=NOW - timedelta(minutes=5),
        )
        session.add(
            CalendarNotificationLink(
                notification_id=fresh_calendar.id,
                household_id=1,
                user_id=1,
                target_kind="calendar_event",
                event_id=event.id,
                created_at=NOW - timedelta(minutes=5),
            )
        )
        old_calendar = _notification(
            session,
            module="calendar",
            category="calendar_change",
            created_at=NOW - timedelta(hours=3),
        )
        session.add(
            CalendarNotificationLink(
                notification_id=old_calendar.id,
                household_id=1,
                user_id=1,
                target_kind="calendar_event",
                event_id=event.id,
                created_at=NOW - timedelta(hours=3),
            )
        )
        fresh_chore = _notification(
            session,
            module="chores",
            category="approval",
            created_at=NOW - timedelta(minutes=2),
        )
        disabled_chore_category = _notification(
            session,
            module="chores",
            category="due_soon",
            created_at=NOW - timedelta(minutes=3),
        )
        _notification(
            session,
            module="chores",
            category="approval",
            created_at=NOW - timedelta(minutes=1),
            read=True,
        )
        session.flush()
        session.expire_all()

        before = (len(session.new), len(session.dirty), len(session.deleted))
        snapshot = build_direct_alert_snapshot(
            session,
            user=user,
            auth_session=auth_session,
            now=NOW,
        )
        after = (len(session.new), len(session.dirty), len(session.deleted))

        assert before == after == (0, 0, 0)
        assert snapshot.version == 1
        assert snapshot.user_id == 1
        assert snapshot.household_id == 1
        assert HEX_64.fullmatch(snapshot.binding)
        assert snapshot.valid_until_ms == int((NOW + timedelta(hours=10)).timestamp() * 1000)
        assert snapshot.enabled == ["calendar", "chores"]
        assert len(snapshot.alerts) == 3
        assert all(HEX_64.fullmatch(alert.key) for alert in snapshot.alerts)
        assert len({alert.key for alert in snapshot.alerts}) == 3
        assert {alert.module for alert in snapshot.alerts} == {"calendar", "chores"}

        root_key = direct_alert_key("calendar", f"trigger:{root.logical_key}")
        root_alert = next(alert for alert in snapshot.alerts if alert.key == root_key)
        assert root_alert.due_ms == int(quiet.due_at.replace(tzinfo=UTC).timestamp() * 1000)
        assert direct_alert_key("calendar", f"trigger:{non_native.logical_key}") not in {
            alert.key for alert in snapshot.alerts
        }
        assert direct_alert_key("calendar", f"notification:{old_calendar.id}") not in {
            alert.key for alert in snapshot.alerts
        }
        assert direct_alert_key("chores", f"notification:{fresh_chore.id}") in {
            alert.key for alert in snapshot.alerts
        }
        assert direct_alert_key(
            "chores", f"notification:{disabled_chore_category.id}"
        ) not in {alert.key for alert in snapshot.alerts}
        assert "Private calendar title" not in snapshot.model_dump_json()
        assert "/private" not in snapshot.model_dump_json()
    finally:
        session.close()
        session.bind.dispose()


def test_snapshot_honors_quiet_hours_snooze_expiry_and_session_lease(tmp_path: Path) -> None:
    session = _session(tmp_path)
    try:
        user, auth_session, event = _seed(session)
        preference = session.get(CalendarReminderPreference, user.id)
        preference.quiet_enabled = True
        preference.quiet_start = "21:00"
        preference.quiet_end = "07:00"
        settings = session.get(NotificationPreference, (user.id, "calendar"))
        calendar_settings = json.loads(settings.settings_json)
        calendar_settings["quiet_hours_enabled"] = True
        settings.settings_json = json.dumps(calendar_settings)
        auth_session.expires_at = NOW + timedelta(hours=3)
        session.flush()

        trigger = CalendarReminderTrigger(
            id="55555555-5555-5555-5555-555555555555",
            household_id=1,
            user_id=1,
            event_id=event.id,
            kind="upcoming",
            channels_json='["native_push"]',
            logical_key="calendar:quiet-projection",
            due_at=datetime(2026, 12, 23, 22),
            snoozed_until=datetime(2026, 12, 23, 23),
            expires_at=datetime(2026, 12, 24, 8),
            event_version=3,
            rule_revision=4,
            state="scheduled",
            created_at=NOW,
        )
        expired_during_quiet = CalendarReminderTrigger(
            id="66666666-6666-6666-6666-666666666666",
            household_id=1,
            user_id=1,
            event_id=event.id,
            kind="upcoming",
            channels_json='["native_push"]',
            logical_key="calendar:expires-in-quiet",
            due_at=datetime(2026, 12, 23, 22),
            expires_at=datetime(2026, 12, 24, 6),
            event_version=3,
            rule_revision=4,
            state="scheduled",
            created_at=NOW,
        )
        session.add_all([trigger, expired_during_quiet])
        session.flush()

        snapshot = build_direct_alert_snapshot(
            session,
            user=user,
            auth_session=auth_session,
            now=NOW,
        )

        assert snapshot.valid_until_ms == int((NOW + timedelta(hours=3)).timestamp() * 1000)
        assert len(snapshot.alerts) == 1
        assert snapshot.alerts[0].due_ms == int(datetime(2026, 12, 24, 7, tzinfo=UTC).timestamp() * 1000)
        assert snapshot.alerts[0].expires_ms == int(datetime(2026, 12, 24, 8, tzinfo=UTC).timestamp() * 1000)
    finally:
        session.close()
        session.bind.dispose()


def _request(query: bytes = b"") -> Request:
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "GET",
            "scheme": "https",
            "path": "/chore-api/push/direct/snapshot",
            "raw_path": b"/chore-api/push/direct/snapshot",
            "query_string": query,
            "headers": [],
            "client": ("127.0.0.1", 1),
            "server": ("example.test", 443),
            "root_path": "",
        }
    )


def test_route_rejects_query_and_returns_exact_private_no_store_contract(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path)
    try:
        user, auth_session, _ = _seed(session)
        session.flush()
        response = Response()
        snapshot = direct_alert_snapshot(
            request=_request(),
            response=response,
            context=_DirectAlertContext(session, user, auth_session),
        )
        expected_binding = __import__("hashlib").sha256(
            b"family-manager.direct-alert.binding.v1\0"
            + auth_session.token_hash.encode("ascii")
        ).hexdigest()

        assert response.headers["cache-control"] == "private, no-store"
        assert snapshot.binding == expected_binding
        assert set(snapshot.model_dump()) == {
        "version",
        "user_id",
        "household_id",
        "binding",
        "now_ms",
        "valid_until_ms",
        "enabled",
        "alerts",
        }
        try:
            direct_alert_snapshot(
                request=_request(b"user_id=1"),
                response=Response(),
                context=_DirectAlertContext(session, user, auth_session),
            )
        except HTTPException as error:
            assert error.status_code == 400
        else:
            raise AssertionError("Snapshot query parameters must be rejected.")
    finally:
        session.close()
        session.bind.dispose()
