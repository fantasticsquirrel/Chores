from __future__ import annotations

import base64
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.api.calendar_display import display_manager, router
from app.api.dependencies import get_db_session
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.error_handling import CsrfProtectionMiddleware
from app.models.calendar_display import CalendarDisplay
from app.models.enums import UserRole
from app.models.identity import User
from app.services.calendar.display_feed import SafeDisplayOccurrence
from app.services.calendar.access import CalendarError
from app.services.calendar.members import sync_household_members
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


PASSWORD_HASH = "unused-in-display-tests"
CHALLENGE = base64.urlsafe_b64encode(bytes(range(32))).rstrip(b"=").decode()
BASE = "/chore-api/calendar"


@pytest.fixture
def display_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'display.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "d" * 32)
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Display home", timezone="Europe/Berlin"
        )
        parent = User(
            household_id=household.id,
            email="display-parent@example.test",
            password_hash=PASSWORD_HASH,
            role=UserRole.PARENT,
        )
        session.add(parent)
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        session.commit()
        parent_id = parent.id
        household_id = household.id

    app = FastAPI()
    app.add_middleware(CsrfProtectionMiddleware)
    app.include_router(router, prefix="/chore-api/calendar")

    @app.exception_handler(CalendarError)
    async def calendar_error_handler(_: Request, error: CalendarError):
        return JSONResponse(
            status_code=error.status_code,
            content={
                "error": {
                    "code": error.code,
                    "message": error.message,
                    **(error.extra or {}),
                }
            },
        )

    def session_override():
        with factory() as session:
            yield session

    def manager_override():
        with factory() as session:
            return session.get(User, parent_id)

    app.dependency_overrides[get_db_session] = session_override
    app.dependency_overrides[display_manager] = manager_override
    with TestClient(app, base_url="https://testserver") as client:
        yield client, factory, parent_id, household_id


def _policy() -> dict:
    return {
        "preset": "week",
        "orientation": "landscape",
        "font_scale": "large",
        "member_ids": [],
        "layers": ["events"],
        "theme": "night",
        "sleep_schedule": {
            "enabled": True,
            "start": "22:00",
            "end": "06:30",
            "timezone": "Europe/Berlin",
        },
        "rotate_presets": ["today", "week"],
        "chime": False,
    }


def _pair_and_exchange(
    client: TestClient,
    *,
    device_name: str = "Kitchen",
    transport: str = "native",
    policy: dict | None = None,
) -> tuple[str, str, dict]:
    approved_policy = policy or _policy()
    started = client.post(
        f"{BASE}/display/pair",
        json={
            "device_name": device_name,
            "device_challenge": CHALLENGE,
            "capabilities": {
                "orientations": ["landscape", "portrait"],
                "wake_lock": True,
                "fullscreen": True,
            },
        },
    )
    assert started.status_code == 201, started.text
    started_body = started.json()
    lookup = client.post(
        f"{BASE}/displays/pairings/lookup",
        json={"user_code": started_body["user_code"], "policy": approved_policy},
    )
    assert lookup.status_code == 200, lookup.text
    pairing = lookup.json()
    assert pairing["expected_challenge"] != CHALLENGE
    assert pairing["preview"]["policy"] == approved_policy

    approved = client.post(
        f"{BASE}/displays/pairings/{pairing['pairing_id']}/approve",
        json={
            "operation_id": f"approve-{device_name}",
            "expected_challenge": pairing["expected_challenge"],
            "device_name": device_name,
            "policy": approved_policy,
        },
    )
    assert approved.status_code == 200, approved.text
    display_id = approved.json()["result"]["id"]

    polled = client.post(
        f"{BASE}/display/pair/poll",
        json={
            "pairing_id": pairing["pairing_id"],
            "device_challenge": CHALLENGE,
        },
    )
    assert polled.status_code == 200, polled.text
    assert set(polled.json()) == {"status", "exchange_token", "expires_at"}
    exchanged = client.post(
        f"{BASE}/display/pair/exchange",
        headers={"X-Calendar-Display-Transport": transport},
        json={
            "pairing_id": pairing["pairing_id"],
            "device_challenge": CHALLENGE,
            "exchange_token": polled.json()["exchange_token"],
        },
    )
    assert exchanged.status_code == 200, exchanged.text
    assert set(exchanged.json()) == {
        "display_id",
        "credential_expires_at",
        "policy_version",
    }
    credential = (
        exchanged.headers["X-Calendar-Display-Credential"]
        if transport == "native"
        else client.cookies["calendar_display_device"]
    )
    assert credential not in exchanged.text
    return display_id, credential, {
        "pairing_id": pairing["pairing_id"],
        "exchange_token": polled.json()["exchange_token"],
    }


def test_pair_exchange_is_one_use_and_account_csrf_does_not_weaken_device_proof(
    display_env,
) -> None:
    client, _, _, _ = display_env
    display_id, credential, exchange = _pair_and_exchange(client)
    assert credential.startswith(f"{display_id}.")

    replay = client.post(
        f"{BASE}/display/pair/exchange",
        headers={"X-Calendar-Display-Transport": "native"},
        json={
            "pairing_id": exchange["pairing_id"],
            "device_challenge": CHALLENGE,
            "exchange_token": exchange["exchange_token"],
        },
    )
    assert replay.status_code == 409
    assert replay.json()["error"]["code"] == "operation_reused"

    # A stray account cookie activates normal CSRF; the route never treats it
    # as display authority. The ordinary sessionless device flow needs no CSRF.
    client.cookies.set("chore_tracker_session", "stray-account-cookie", path="/")
    blocked = client.post(
        f"{BASE}/display/feed",
        headers={"X-Calendar-Display-Credential": credential},
        json={"display_id": display_id},
    )
    assert blocked.status_code == 403
    assert blocked.json()["detail"] == "CSRF token missing or invalid."


def test_display_validation_never_echoes_device_proof(display_env) -> None:
    client, _, _, _ = display_env
    secret = "raw-device-secret-that-must-not-reflect"
    response = client.post(
        f"{BASE}/display/pair",
        json={
            "device_name": "Kitchen",
            "device_challenge": secret,
            "capabilities": {
                "orientations": ["landscape"],
                "wake_lock": True,
                "fullscreen": True,
            },
        },
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert secret not in response.text


def test_sleep_then_parent_revoke_denies_first_wake_feed_and_scopes_activity(
    display_env,
) -> None:
    client, factory, _, _ = display_env
    first_id, first_credential, _ = _pair_and_exchange(client, device_name="Kitchen")
    second_id, second_credential, _ = _pair_and_exchange(client, device_name="Hall")

    wrong_scope = client.post(
        f"{BASE}/display/feed",
        headers={"X-Calendar-Display-Credential": first_credential},
        json={"display_id": second_id},
    )
    assert wrong_scope.status_code == 401
    with factory() as session:
        assert session.get(CalendarDisplay, second_id).last_contact_at is None

    with factory() as session:
        first = session.get(CalendarDisplay, first_id)
        expected_version = first.version
    revoked = client.post(
        f"{BASE}/displays/{first_id}/revoke",
        json={"operation_id": "revoke-sleeping-kitchen", "expected_version": expected_version},
    )
    assert revoked.status_code == 200, revoked.text

    wake = client.post(
        f"{BASE}/display/feed",
        headers={"X-Calendar-Display-Credential": first_credential},
        json={"display_id": first_id},
    )
    assert wake.status_code == 401
    assert wake.json()["error"]["code"] == "device_revoked"

    active = client.post(
        f"{BASE}/display/feed",
        headers={"X-Calendar-Display-Credential": second_credential},
        json={"display_id": second_id},
    )
    assert active.status_code == 200, active.text
    assert active.json()["feed"]["policy"] == {
        key: value for key, value in _policy().items() if key != "member_ids"
    }
    assert "member_ids" not in active.json()["feed"]["policy"]
    assert active.json()["feed"]["credential_expires_at"]
    assert "X-Calendar-Display-Credential" in active.headers


@pytest.mark.parametrize("selected", [False, True])
def test_web_cookie_feed_returns_public_policy_then_private_etag_304(
    display_env, selected: bool
) -> None:
    client, factory, _, household_id = display_env
    policy = _policy()
    selected_member_id: str | None = None
    if selected:
        with factory() as session:
            selected_member = sync_household_members(
                session, household_id=household_id
            )[0]
            session.commit()
            selected_member_id = selected_member.id
            policy = _policy() | {"member_ids": [selected_member_id]}
    display_id, credential, _ = _pair_and_exchange(
        client,
        device_name=f"Browser wall {selected}",
        transport="web",
        policy=policy,
    )

    first = client.post(f"{BASE}/display/feed", json={"display_id": display_id})
    assert first.status_code == 200, first.text
    assert first.headers["cache-control"] == "private, no-store"
    assert first.json()["feed"]["policy"] == {
        key: value for key, value in policy.items() if key != "member_ids"
    }
    assert "member_ids" not in first.json()["feed"]["policy"]
    if selected_member_id is not None:
        assert selected_member_id not in first.text
    etag = first.headers["etag"]

    second = client.post(
        f"{BASE}/display/feed",
        json={
            "display_id": display_id,
            "known_policy_version": first.json()["feed"]["policy_version"],
            "if_none_match": etag,
        },
    )
    assert second.status_code == 304, second.text
    assert second.content == b""
    assert second.headers["etag"] == etag
    assert second.headers["cache-control"] == "private, no-store"
    assert second.headers["x-calendar-display-policy-version"] == str(
        first.json()["feed"]["policy_version"]
    )
    assert datetime.fromisoformat(
        second.headers["x-calendar-display-credential-expires-at"].replace(
            "Z", "+00:00"
        )
    )
    assert second.headers["x-calendar-display-refresh-after"] == "30"
    assert client.cookies["calendar_display_device"] != credential


def test_thirty_day_idle_credential_fails_closed(display_env) -> None:
    client, factory, _, _ = display_env
    display_id, credential, _ = _pair_and_exchange(client)
    with factory() as session:
        display = session.get(CalendarDisplay, display_id)
        display.last_contact_at = datetime.now(UTC) - timedelta(days=30, seconds=1)
        display.credential_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        session.commit()

    expired = client.post(
        f"{BASE}/display/feed",
        headers={"X-Calendar-Display-Credential": credential},
        json={"display_id": display_id},
    )
    assert expired.status_code == 401
    assert expired.json()["error"]["code"] == "device_revoked"


def test_safe_feed_filters_scope_and_never_serializes_protected_fields() -> None:
    from app.schemas.calendar_display import DisplayPolicy
    from app.services.calendar.display_feed import build_safe_feed

    policy = DisplayPolicy.model_validate(_policy() | {"member_ids": ["member-a"]})
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    occurrences = [
        SafeDisplayOccurrence(
            opaque_key="visible-source-id",
            original_occurrence_key="occ-visible",
            start="2026-12-18T16:00",
            end="2026-12-18T17:00",
            all_day=False,
            publication_mode="title",
            title="Family dinner",
            safe_label=None,
            scope="family",
            member_ids=("member-a", "member-b"),
            member_accents=("#8A4FFF", "#00BBDD"),
        ),
        SafeDisplayOccurrence(
            opaque_key="private-source-id",
            original_occurrence_key="occ-private",
            start="2026-12-18T18:00",
            end="2026-12-18T19:00",
            all_day=False,
            publication_mode="title",
            title="Private therapy address",
            safe_label=None,
            scope="personal",
            member_ids=("member-a",),
            member_accents=("#FF0000",),
        ),
        SafeDisplayOccurrence(
            opaque_key="personal-safe-source-id",
            original_occurrence_key="occ-personal-safe",
            start="2026-12-18T19:00",
            end="2026-12-18T19:30",
            all_day=False,
            publication_mode="safe_label",
            title="Private health visit",
            safe_label="Appointment",
            scope="personal",
            member_ids=("member-a",),
            member_accents=("#FF0000",),
        ),
        SafeDisplayOccurrence(
            opaque_key="safe-source-id",
            original_occurrence_key="occ-safe",
            start="2026-12-18T20:00",
            end="2026-12-18T21:00",
            all_day=False,
            publication_mode="safe_label",
            title="Secret title",
            safe_label="Pickup",
            scope="selected",
            member_ids=("member-a",),
            member_accents=("#00AA00",),
        ),
        SafeDisplayOccurrence(
            opaque_key="safe-source-id",
            original_occurrence_key="duplicated-raw-key",
            start="2026-12-18T20:00",
            end="2026-12-18T21:00",
            all_day=False,
            publication_mode="safe_label",
            title="Another secret title",
            safe_label="Duplicate pickup",
            scope="selected",
            member_ids=("member-a",),
            member_accents=("#AA00AA",),
        ),
    ]
    feed = build_safe_feed(
        item_salt="test-feed-item-salt",
        household_timezone="Europe/Berlin",
        policy=policy,
        policy_version=3,
        credential_expires_at=now + timedelta(days=30),
        occurrences=occurrences,
        chore_counts=[],
        now=now,
    )
    payload = feed.model_dump(mode="json")
    assert [item["safe_label"] for item in payload["items"]] == ["Family dinner", "Pickup"]
    rendered = str(payload["items"])
    assert "Private therapy" not in rendered
    assert "Appointment" not in rendered
    assert "Secret title" not in rendered
    assert "source-id" not in rendered
    assert "member-a" not in rendered
    assert "member-b" not in rendered
    assert "occ-visible" not in rendered
    assert "occ-safe" not in rendered
    assert all(item["member_accents"] == [] for item in payload["items"])
    assert payload["policy"] == {
        key: value for key, value in _policy().items() if key != "member_ids"
    }
    assert "member_ids" not in payload["policy"]

    management_preview = build_safe_feed(
        item_salt="test-feed-item-salt",
        household_timezone="Europe/Berlin",
        policy=policy,
        policy_version=3,
        credential_expires_at=now + timedelta(days=30),
        occurrences=occurrences,
        chore_counts=[],
        now=now,
        include_management_policy=True,
    )
    assert management_preview.policy == policy
    assert management_preview.policy.member_ids == ["member-a"]


def test_counts_only_feed_never_serializes_event_items() -> None:
    from app.schemas.calendar_display import DisplayChoreCount, DisplayPolicy
    from app.services.calendar.display_feed import build_safe_feed

    policy = DisplayPolicy.model_validate(
        _policy() | {"layers": ["chore_counts"], "member_ids": ["member-a"]}
    )
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    feed = build_safe_feed(
        item_salt="counts-only-feed-salt",
        household_timezone="Europe/Berlin",
        policy=policy,
        policy_version=1,
        credential_expires_at=now + timedelta(days=30),
        occurrences=[
            SafeDisplayOccurrence(
                opaque_key="private-event-id",
                original_occurrence_key="private-occurrence-key",
                start="2026-12-18T16:00",
                end="2026-12-18T17:00",
                all_day=False,
                publication_mode="title",
                title="Family title that is not in this layer",
                safe_label=None,
                scope="family",
                member_ids=("member-a",),
                member_accents=("#8A4FFF",),
            )
        ],
        chore_counts=[DisplayChoreCount(date=date(2026, 12, 18), count=2)],
        now=now,
    )

    payload = feed.model_dump(mode="json")
    assert payload["items"] == []
    assert payload["chore_counts"] == [{"date": "2026-12-18", "count": 2}]
    assert "member_ids" not in payload["policy"]
