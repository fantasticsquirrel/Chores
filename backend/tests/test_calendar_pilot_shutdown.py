from __future__ import annotations

import base64
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.requests import Request

from app.api.modules import (
    _household_module_response,
    set_household_module_access,
)
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models.calendar_display import CalendarDisplay, CalendarDisplayPairing
from app.models.enums import UserRole
from app.models.identity import User
from app.models.platform import PlatformAuditEvent
from app.modules import AVAILABLE_MODULES, MODULE_CALENDAR
from app.schemas.calendar_display import DisplayCapabilities, DisplayPolicy
from app.schemas.modules import SetHouseholdModuleAccessRequest
from app.services.calendar.access import CalendarError
from app.services.calendar.display_pairing import (
    approve_pairing,
    create_pairing,
    exchange_pairing,
    policy_hash,
    poll_pairing,
)
from app.services.calendar.display_security import issue_credential
from app.services.calendar.shutdown import shutdown_calendar
from app.services.modules import ModuleService
from household_fixtures import household_with_owner
from ops_owner_fixtures import age_session, login, owner_env, reauth


NOW = datetime(2026, 12, 19, 10, tzinfo=UTC)
CHALLENGE = base64.urlsafe_b64encode(bytes(range(32))).rstrip(b"=").decode()
PEPPER = "p" * 32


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
def pilot_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'pilot.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", PEPPER)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        first = household_with_owner(session, name="First home", timezone="UTC")
        second = household_with_owner(session, name="Second home", timezone="UTC")
        first_owner = session.get(User, first.owner_user_id)
        second_owner = session.get(User, second.owner_user_id)
        assert first_owner is not None and second_owner is not None
        first_owner.role = UserRole.PARENT_ADMIN
        second_owner.role = UserRole.PARENT_ADMIN
        service = ModuleService()
        service.ensure_catalog(session)
        service.set_household_access(
            session,
            household_id=first.id,
            module_key=MODULE_CALENDAR,
            enabled=True,
        )
        service.set_household_access(
            session,
            household_id=second.id,
            module_key=MODULE_CALENDAR,
            enabled=True,
        )
        session.commit()
        yield factory, (first.id, first_owner.id), (second.id, second_owner.id)


def _request() -> Request:
    return Request({"type": "http", "method": "PUT", "path": "/modules"})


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
        feed_item_salt="a" * 64,
        credential_expires_at=NOW + timedelta(days=30),
        created_at=NOW,
        updated_at=NOW,
    )
    session.add(display)
    session.flush()
    credential, hashed = issue_credential(display.id)
    display.credential_hash = hashed
    display.previous_credential_hash = "b" * 64
    display.previous_credential_expires_at = NOW + timedelta(seconds=90)
    return display, credential


def _approved_pairing(
    session: Session, *, household_id: int, approver_id: int, display_id: str
) -> CalendarDisplayPairing:
    pairing = CalendarDisplayPairing(
        user_code_hash=f"{display_id.replace('-', ''):0<64}"[:64],
        challenge_hash="c" * 64,
        device_name="Wall",
        capabilities_json="{}",
        status="approved",
        expires_at=NOW + timedelta(minutes=5),
        approved_at=NOW,
        approved_by_user_id=approver_id,
        household_id=household_id,
        display_id=display_id,
        exchange_token_hash="d" * 64,
        exchange_expires_at=NOW + timedelta(minutes=2),
        created_at=NOW,
    )
    session.add(pairing)
    return pairing


def test_household_admin_cannot_activate_calendar_during_pilot(pilot_env) -> None:
    factory, (household_id, owner_id), _ = pilot_env
    with factory() as session:
        service = ModuleService()
        service.set_household_access(
            session,
            household_id=household_id,
            module_key=MODULE_CALENDAR,
            enabled=False,
        )
        session.commit()
    with factory() as session:
        owner = session.get(User, owner_id)
        calendar = next(
            module for module in AVAILABLE_MODULES if module.key == MODULE_CALENDAR
        )
        response = _household_module_response(calendar, enabled=False)
        assert response.can_manage is False
        assert response.can_disable is False
        with pytest.raises(HTTPException) as blocked:
            set_household_module_access(
                MODULE_CALENDAR,
                SetHouseholdModuleAccessRequest(enabled=True),
                _request(),
                owner,
                session,
            )
        assert blocked.value.status_code == 403
        access = {
            module.key: enabled
            for module, enabled in service.list_household_access(
                session, household_id
            )
        }
        assert access[MODULE_CALENDAR] is False
        service.set_household_access(
            session,
            household_id=household_id,
            module_key=MODULE_CALENDAR,
            enabled=True,
        )
        enabled_response = _household_module_response(calendar, enabled=True)
        assert enabled_response.can_manage is True
        assert enabled_response.can_disable is True


def test_only_recently_reauthenticated_owner_can_opt_household_into_calendar(
    owner_env,
) -> None:
    env = owner_env
    headers = login(env)
    age_session(env)
    url = "/ops-api/owner/households/101/modules/calendar"
    payload = {
        "enabled": True,
        "expected_enabled": False,
        "reason": "Approved controlled pilot household",
    }
    denied = env["client"].post(url, headers=headers, json=payload)
    assert denied.status_code == 403
    reauth(env, headers)
    enabled = env["client"].post(url, headers=headers, json=payload)
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["effective_enabled"] is True
    with env["sf"]() as session:
        event = session.scalar(
            select(PlatformAuditEvent).where(
                PlatformAuditEvent.event_type
                == "module.household_access_changed"
            )
        )
        assert event is not None
        assert event.household_id == 101
        assert json.loads(event.details_json) == {
            "module_key": MODULE_CALENDAR,
            "previous_enabled": False,
            "enabled": True,
        }
    stale = env["client"].post(url, headers=headers, json=payload)
    assert stale.status_code == 409


def test_household_shutdown_is_scoped_and_rollback_restores_credentials(
    pilot_env,
) -> None:
    factory, first, second = pilot_env
    with factory() as session:
        first_display, _ = _display(
            session, household_id=first[0], approver_id=first[1], name="First"
        )
        second_display, _ = _display(
            session, household_id=second[0], approver_id=second[1], name="Second"
        )
        first_pairing = _approved_pairing(
            session,
            household_id=first[0],
            approver_id=first[1],
            display_id=first_display.id,
        )
        second_pairing = _approved_pairing(
            session,
            household_id=second[0],
            approver_id=second[1],
            display_id=second_display.id,
        )
        anonymous = CalendarDisplayPairing(
            user_code_hash="e" * 64,
            challenge_hash="f" * 64,
            device_name="Anonymous",
            capabilities_json="{}",
            status="pending",
            expires_at=NOW + timedelta(minutes=5),
            created_at=NOW,
        )
        session.add(anonymous)
        session.commit()
        ids = first_display.id, second_display.id, first_pairing.id, second_pairing.id, anonymous.id

    with factory() as session:
        shutdown_calendar(session, household_id=first[0], displays_only=True)
        session.rollback()
    with factory() as session:
        restored = session.get(CalendarDisplay, ids[0])
        assert restored.status == "active"
        assert restored.credential_hash is not None
        assert session.get(CalendarDisplayPairing, ids[2]).status == "approved"

    with factory() as session:
        shutdown_calendar(session, household_id=first[0], displays_only=True)
        session.commit()
    with factory() as session:
        revoked = session.get(CalendarDisplay, ids[0])
        unaffected = session.get(CalendarDisplay, ids[1])
        expired = session.get(CalendarDisplayPairing, ids[2])
        other_exchange = session.get(CalendarDisplayPairing, ids[3])
        pending = session.get(CalendarDisplayPairing, ids[4])
        assert revoked.status == "revoked" and revoked.revoked_at is not None
        assert revoked.credential_hash is None
        assert revoked.previous_credential_hash is None
        assert revoked.previous_credential_expires_at is None
        assert revoked.credential_expires_at is None
        assert unaffected.status == "active" and unaffected.credential_hash is not None
        assert expired.status == "expired"
        assert expired.exchange_token_hash is None
        assert expired.exchange_expires_at is None
        assert other_exchange.status == "approved"
        assert pending.status == "pending"


def test_revoked_approver_cannot_poll_or_exchange_before_mutation(pilot_env) -> None:
    factory, (household_id, _owner_id), _ = pilot_env
    with factory() as session:
        approver = User(
            household_id=household_id,
            email="stale-approver@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            active=True,
        )
        session.add(approver)
        session.flush()
        pairing, _ = create_pairing(
            session,
            device_name="Kitchen",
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
            approver_user_id=approver.id,
            expected_challenge=pairing.challenge_hash,
            device_name="Kitchen",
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
        session.commit()
        pairing_id, display_id, approver_id = pairing.id, display.id, approver.id
    stale_session = factory(expire_on_commit=False)
    try:
        stale_user = stale_session.get(User, approver_id)
        assert stale_user is not None and stale_user.active is True
        stale_session.commit()
        with factory() as session:
            session.get(User, approver_id).active = False
            session.commit()

        before = stale_session.get(CalendarDisplayPairing, pairing_id)
        last_poll = before.last_poll_at
        with pytest.raises(CalendarError) as poll_denied:
            poll_pairing(
                stale_session,
                pairing_id=pairing_id,
                device_challenge=CHALLENGE,
                pepper=PEPPER,
                now=NOW + timedelta(seconds=2),
            )
        assert poll_denied.value.code == "device_revoked"
        assert before.last_poll_at == last_poll
        with pytest.raises(CalendarError) as exchange_denied:
            exchange_pairing(
                stale_session,
                pairing_id=pairing_id,
                device_challenge=CHALLENGE,
                exchange_token=token,
                now=NOW + timedelta(seconds=2),
            )
        assert exchange_denied.value.code == "device_revoked"
        assert stale_session.get(CalendarDisplay, display_id).credential_hash is None
    finally:
        stale_session.close()


def test_user_scope_requires_household_and_revokes_only_that_approver(
    pilot_env,
) -> None:
    factory, (household_id, owner_id), _ = pilot_env
    with factory() as session:
        parent = User(
            household_id=household_id,
            email="other-approver@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        session.add(parent)
        session.flush()
        owned, _ = _display(
            session, household_id=household_id, approver_id=owner_id, name="Owned"
        )
        other, _ = _display(
            session, household_id=household_id, approver_id=parent.id, name="Other"
        )
        session.commit()
        parent_id, ids = parent.id, (owned.id, other.id)
    with factory() as session:
        with pytest.raises(ValueError):
            shutdown_calendar(session, household_id=None, user_id=owner_id)
        with pytest.raises(ValueError):
            shutdown_calendar(
                session, household_id=household_id + 1, user_id=owner_id
            )
        shutdown_calendar(
            session,
            household_id=household_id,
            user_id=owner_id,
            displays_only=True,
        )
        session.commit()
    with factory() as session:
        assert session.get(CalendarDisplay, ids[0]).status == "revoked"
        assert session.get(CalendarDisplay, ids[1]).status == "active"
        assert session.get(User, parent_id).active is True
