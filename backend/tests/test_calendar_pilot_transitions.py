from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models.calendar_display import CalendarDisplay, CalendarDisplayPairing
from app.models.enums import UserRole
from app.models.identity import User
from app.models.notifications import Notification
from app.modules import MODULE_CALENDAR
from app.schemas.calendar_display import DisplayCapabilities, DisplayPolicy
from app.services.calendar.access import CalendarError
from app.services.calendar.display_pairing import (
    approve_pairing,
    create_pairing,
    exchange_pairing,
    policy_hash,
    poll_pairing,
)
from app.services.calendar.display_security import authorize_and_rotate, issue_credential
from app.services.modules import ModuleService
from app.services.ops import owner_management
from household_fixtures import household_with_owner


NOW = datetime(2026, 12, 19, 14, tzinfo=UTC)
PEPPER = "t" * 32
CHALLENGE = base64.urlsafe_b64encode(bytes(reversed(range(32)))).rstrip(b"=").decode()


def _policy() -> DisplayPolicy:
    return DisplayPolicy(
        preset="today",
        orientation="landscape",
        font_scale="large",
        member_ids=[],
        layers=["events"],
        theme="night",
        sleep_schedule={
            "enabled": False,
            "start": "22:00",
            "end": "06:00",
            "timezone": "UTC",
        },
        rotate_presets=[],
        chime=False,
    )


@pytest.fixture
def transition_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'transitions.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", PEPPER)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        homes = [
            household_with_owner(session, name=name, timezone="UTC")
            for name in ("Pilot", "Other", "Missing row")
        ]
        service = ModuleService()
        service.ensure_catalog(session)
        for home in homes[:2]:
            service.set_household_access(
                session,
                household_id=home.id,
                module_key=MODULE_CALENDAR,
                enabled=True,
            )
        session.commit()
        ids = tuple((home.id, home.owner_user_id) for home in homes)
    return factory, ids


def _display(
    session: Session, *, household_id: int, approver_id: int, name: str
) -> tuple[CalendarDisplay, str]:
    display = CalendarDisplay(
        household_id=household_id,
        approved_by_user_id=approver_id,
        name=name,
        status="active",
        version=1,
        policy_version=1,
        policy_json=_policy().model_dump_json(),
        feed_item_salt="7" * 64,
        credential_expires_at=NOW + timedelta(days=30),
        created_at=NOW,
        updated_at=NOW,
    )
    session.add(display)
    session.flush()
    credential, hashed = issue_credential(display.id)
    display.credential_hash = hashed
    return display, credential


def _approved(
    session: Session, *, household_id: int, approver_id: int, name: str
) -> tuple[CalendarDisplayPairing, CalendarDisplay, str]:
    pairing, _ = create_pairing(
        session,
        device_name=name,
        device_challenge=CHALLENGE,
        capabilities=DisplayCapabilities(
            orientations=["landscape"], wake_lock=True, fullscreen=True
        ),
        pepper=PEPPER,
        now=NOW,
    )
    pairing.household_id = household_id
    pairing.preview_policy_hash = policy_hash(_policy())
    display = approve_pairing(
        session,
        pairing=pairing,
        household_id=household_id,
        approver_user_id=approver_id,
        expected_challenge=pairing.challenge_hash,
        device_name=name,
        policy=_policy(),
        pepper=PEPPER,
        now=NOW,
    )
    token = poll_pairing(
        session,
        pairing_id=pairing.id,
        device_challenge=CHALLENGE,
        pepper=PEPPER,
        now=NOW + timedelta(seconds=1),
    )[2]
    assert token is not None
    return pairing, display, token


def _assert_credential_denied(factory, display_id: str, credential: str) -> None:
    with factory() as session, pytest.raises(CalendarError) as denied:
        authorize_and_rotate(
            session,
            requested_display_id=display_id,
            credential=credential,
            now=NOW + timedelta(minutes=5),
        )
    assert denied.value.code == "device_revoked"


def _fresh_pairing_works(factory, household_id: int, approver_id: int) -> None:
    with factory() as session:
        pairing, display, token = _approved(
            session,
            household_id=household_id,
            approver_id=approver_id,
            name="Fresh display",
        )
        _, credential = exchange_pairing(
            session,
            pairing_id=pairing.id,
            device_challenge=CHALLENGE,
            exchange_token=token,
            now=NOW + timedelta(seconds=2),
        )
        session.commit()
        assert credential.startswith(f"{display.id}.")


def test_owner_household_cycle_is_atomic_scoped_and_requires_fresh_pairing(
    transition_env,
) -> None:
    factory, (first, second, missing) = transition_env
    with factory() as session:
        baseline = {
            module.key: enabled
            for module, enabled in ModuleService().list_household_access(
                session, first[0]
            )
            if module.key != MODULE_CALENDAR
        }
    with factory() as session:
        first_display, original = _display(
            session, household_id=first[0], approver_id=first[1], name="Pilot wall"
        )
        first_display, replacement = authorize_and_rotate(
            session,
            requested_display_id=first_display.id,
            credential=original,
            now=NOW + timedelta(seconds=1),
        )
        pairing, _, token = _approved(
            session,
            household_id=first[0],
            approver_id=first[1],
            name="Approved before shutdown",
        )
        other_display, other_credential = _display(
            session, household_id=second[0], approver_id=second[1], name="Other wall"
        )
        session.commit()
        first_display_id = first_display.id
        pairing_id = pairing.id
        other_display_id = other_display.id

    with factory() as session:
        owner_management.change_module(
            session,
            module_key=MODULE_CALENDAR,
            household_id=first[0],
            enabled=False,
            expected_enabled=True,
        )
        session.rollback()
    with factory() as session:
        assert session.get(CalendarDisplay, first_display_id).status == "active"
        assert session.get(CalendarDisplayPairing, pairing_id).status == "approved"
        state = dict(
            (module.key, enabled)
            for module, enabled in ModuleService().list_household_access(
                session, first[0]
            )
        )
        assert state[MODULE_CALENDAR] is True

    with factory() as session:
        off = owner_management.change_module(
            session,
            module_key=MODULE_CALENDAR,
            household_id=first[0],
            enabled=False,
            expected_enabled=True,
        )
        assert off["effective_enabled"] is False
        session.commit()
    with factory() as session:
        forced, _ = _display(
            session,
            household_id=first[0],
            approver_id=first[1],
            name="Forced while household off",
        )
        session.commit()
        forced_id = forced.id
    with factory() as session:
        on = owner_management.change_module(
            session,
            module_key=MODULE_CALENDAR,
            household_id=first[0],
            enabled=True,
            expected_enabled=False,
        )
        assert on["effective_enabled"] is True
        session.commit()
    with factory() as session:
        assert session.get(CalendarDisplay, forced_id).status == "revoked"
        unchanged = {
            module.key: enabled
            for module, enabled in ModuleService().list_household_access(
                session, first[0]
            )
            if module.key != MODULE_CALENDAR
        }
        assert unchanged == baseline

    _assert_credential_denied(factory, first_display_id, original)
    _assert_credential_denied(factory, first_display_id, replacement)
    with factory() as session, pytest.raises(CalendarError) as denied_exchange:
        exchange_pairing(
            session,
            pairing_id=pairing_id,
            device_challenge=CHALLENGE,
            exchange_token=token,
            now=NOW + timedelta(seconds=2),
        )
    assert denied_exchange.value.code == "pairing_expired"
    with factory() as session:
        _, rotated = authorize_and_rotate(
            session,
            requested_display_id=other_display_id,
            credential=other_credential,
            now=NOW + timedelta(minutes=5),
        )
        session.commit()
        assert rotated != other_credential

    with factory() as session:
        missing_state = dict(
            (module.key, enabled)
            for module, enabled in ModuleService().list_household_access(
                session, missing[0]
            )
        )
        assert missing_state[MODULE_CALENDAR] is False
        stale, _ = _display(
            session,
            household_id=missing[0],
            approver_id=missing[1],
            name="Stale missing-row display",
        )
        notice = _notification(
            session, missing[0], missing[1], "Preserved on widening"
        )
        session.flush()
        stale_id = stale.id
        notice_id = notice.id
        enabled = owner_management.change_module(
            session,
            module_key=MODULE_CALENDAR,
            household_id=missing[0],
            enabled=True,
            expected_enabled=False,
        )
        assert enabled["effective_enabled"] is True
        session.commit()
    with factory() as session:
        assert session.get(CalendarDisplay, stale_id).status == "revoked"
        assert session.get(Notification, notice_id).in_app_visible is True
    _fresh_pairing_works(factory, first[0], first[1])
    _fresh_pairing_works(factory, missing[0], missing[1])


def test_owner_global_cycle_never_revives_old_device_authority(
    transition_env,
) -> None:
    factory, (first, _, _) = transition_env
    with factory() as session:
        display, credential = _display(
            session, household_id=first[0], approver_id=first[1], name="Global wall"
        )
        session.commit()
        display_id = display.id
    with factory() as session:
        off = owner_management.change_module(
            session,
            module_key=MODULE_CALENDAR,
            household_id=None,
            enabled=False,
            expected_enabled=True,
        )
        assert off["enabled"] is False
        session.commit()
    with factory() as session:
        forced, _ = _display(
            session,
            household_id=first[0],
            approver_id=first[1],
            name="Forced while global off",
        )
        notice = _notification(
            session, first[0], first[1], "Preserved global widening"
        )
        session.commit()
        forced_id = forced.id
        notice_id = notice.id
    with factory() as session:
        on = owner_management.change_module(
            session,
            module_key=MODULE_CALENDAR,
            household_id=None,
            enabled=True,
            expected_enabled=False,
        )
        assert on["enabled"] is True
        session.commit()
    _assert_credential_denied(factory, display_id, credential)
    with factory() as session:
        assert session.get(CalendarDisplay, forced_id).status == "revoked"
        assert session.get(Notification, notice_id).in_app_visible is True
    _fresh_pairing_works(factory, first[0], first[1])


def _notification(session: Session, household_id: int, user_id: int, title: str):
    row = Notification(
        household_id=household_id,
        user_id=user_id,
        module_key=MODULE_CALENDAR,
        category="calendar_reminder",
        title=title,
        body="Keep history",
        in_app_visible=True,
    )
    session.add(row)
    session.flush()
    return row


def test_real_user_access_loss_distinguishes_manage_from_view_and_restores(
    transition_env,
) -> None:
    factory, (first, _, _) = transition_env
    with factory() as session:
        parent = User(
            household_id=first[0],
            email="view-loss@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            active=True,
        )
        session.add(parent)
        session.flush()
        managed, _ = _display(
            session, household_id=first[0], approver_id=first[1], name="Managed"
        )
        viewed, _ = _display(
            session, household_id=first[0], approver_id=parent.id, name="Viewed"
        )
        owner_notice = _notification(session, first[0], first[1], "Owner")
        parent_notice = _notification(session, first[0], parent.id, "Parent")
        session.commit()
        ids = managed.id, viewed.id, owner_notice.id, parent_notice.id, parent.id

    service = ModuleService()
    with factory() as session:
        owner = session.get(User, first[1])
        service.set_user_access(
            session,
            owner,
            MODULE_CALENDAR,
            can_view=True,
            can_manage=False,
        )
        session.commit()
    with factory() as session:
        assert session.get(CalendarDisplay, ids[0]).status == "revoked"
        assert session.get(Notification, ids[2]).in_app_visible is True
        owner = session.get(User, first[1])
        service.set_user_access(
            session,
            owner,
            MODULE_CALENDAR,
            can_view=True,
            can_manage=True,
        )
        session.commit()
    with factory() as session:
        assert session.get(CalendarDisplay, ids[0]).status == "revoked"
        parent = session.get(User, ids[4])
        service.set_user_access(
            session,
            parent,
            MODULE_CALENDAR,
            can_view=False,
            can_manage=False,
        )
        session.commit()
    with factory() as session:
        assert session.get(CalendarDisplay, ids[1]).status == "revoked"
        assert session.get(Notification, ids[3]).in_app_visible is False
        assert session.get(Notification, ids[2]).in_app_visible is True
        parent = session.get(User, ids[4])
        service.set_user_access(
            session,
            parent,
            MODULE_CALENDAR,
            can_view=True,
            can_manage=True,
        )
        session.commit()
    with factory() as session:
        assert session.get(CalendarDisplay, ids[1]).status == "revoked"
        assert session.get(Notification, ids[3]).in_app_visible is False
    _fresh_pairing_works(factory, first[0], first[1])
    _fresh_pairing_works(factory, first[0], ids[4])


def test_non_calendar_user_updates_do_not_run_calendar_transition_checks(
    transition_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory, (first, _, _) = transition_env
    service = ModuleService()

    def unexpected_transition_check(*_args, **_kwargs):
        raise AssertionError("non-Calendar access update resolved transition state")

    monkeypatch.setattr(service, "can_access_module", unexpected_transition_check)
    with factory() as session:
        user = session.get(User, first[1])
        service.set_user_access(
            session,
            user,
            "chores",
            can_view=True,
            can_manage=False,
        )
        session.commit()
