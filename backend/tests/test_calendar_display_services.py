from __future__ import annotations

import base64
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from starlette.responses import Response

from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models.calendar_display import CalendarDisplay, CalendarDisplayPairing
from app.models.calendar import CalendarEvent, CalendarEventParticipant
from app.models.chores import Chore
from app.models.enums import AssignmentMode, CompletionMode, ScheduleMode, UserRole
from app.models.identity import Child, User
from app.schemas.calendar_display import (
    DisplayCapabilities,
    DisplayPairStartRequest,
    DisplayPolicy,
)
from app.services.calendar.access import CalendarError, sync_household_members
from app.services.calendar.display_pairing import (
    approve_pairing,
    create_pairing,
    exchange_pairing,
    poll_pairing,
    policy_hash,
)
from app.services.calendar.display_qr import safe_pairing_qr
from app.services.calendar.display_http import set_device_credential
from app.services.calendar.display_management import (
    revoke_managed_display,
    validate_policy_members,
)
from app.services.calendar.display_feed import current_display_feed, display_range
from app.services.calendar.display_preview import build_pairing_preview
from app.services.calendar.display_security import (
    authorize_and_rotate,
    enforce_rate_limit,
    issue_credential,
)
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


CHALLENGE = base64.urlsafe_b64encode(bytes(range(32))).rstrip(b"=").decode()
PEPPER = "p" * 32


def _policy() -> DisplayPolicy:
    return DisplayPolicy.model_validate(
        {
            "preset": "today",
            "orientation": "auto",
            "font_scale": "large",
            "member_ids": [],
            "layers": ["events"],
            "theme": "auto",
            "sleep_schedule": {
                "enabled": False,
                "start": "22:00",
                "end": "06:00",
                "timezone": "Europe/Berlin",
            },
            "rotate_presets": [],
            "chime": False,
        }
    )


@pytest.fixture
def service_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'display-services.sqlite'}")
    monkeypatch.setenv("SECRET_KEY", "s" * 32)
    get_settings.cache_clear()
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="Display services", timezone="Europe/Berlin"
        )
        owner_id = household.owner_user_id
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session,
            household_id=household.id,
            module_key="calendar",
            enabled=True,
        )
        session.commit()
        yield factory, household.id, owner_id


def test_exchange_is_one_use_and_never_replays_credential(service_env) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        pairing, _ = create_pairing(
            session,
            device_name="Kitchen",
            device_challenge=CHALLENGE,
            capabilities=DisplayCapabilities(
                orientations=["landscape"], wake_lock=True, fullscreen=True
            ),
            pepper=PEPPER,
            now=now,
        )
        pairing.household_id = household_id
        assert len(pairing.challenge_hash) == 43
        pairing.preview_policy_hash = policy_hash(_policy())
        changed_policy = _policy().model_copy(update={"preset": "week"})
        with pytest.raises(CalendarError) as unpreviewed:
            approve_pairing(
                session,
                pairing=pairing,
                household_id=household_id,
                approver_user_id=owner_id,
                expected_challenge=pairing.challenge_hash,
                device_name="Kitchen",
                policy=changed_policy,
                pepper=PEPPER,
                now=now,
            )
        assert unpreviewed.value.code == "stale_version"
        approve_pairing(
            session,
            pairing=pairing,
            household_id=household_id,
            approver_user_id=owner_id,
            expected_challenge=pairing.challenge_hash,
            device_name="Kitchen",
            policy=_policy(),
            pepper=PEPPER,
            now=now,
        )
        session.commit()
        pairing_id = pairing.id

    with factory() as session:
        state, _, token = poll_pairing(
            session,
            pairing_id=pairing_id,
            device_challenge=CHALLENGE,
            pepper=PEPPER,
            now=now + timedelta(seconds=1),
        )
        assert state == "approved" and token is not None
        display, credential = exchange_pairing(
            session,
            pairing_id=pairing_id,
            device_challenge=CHALLENGE,
            exchange_token=token,
            now=now + timedelta(seconds=2),
        )
        session.commit()
        assert credential.startswith(f"{display.id}.")

    with factory() as session, pytest.raises(CalendarError) as replay:
        exchange_pairing(
            session,
            pairing_id=pairing_id,
            device_challenge=CHALLENGE,
            exchange_token=token,
            now=now + timedelta(seconds=3),
        )
    assert replay.value.code == "operation_reused"


def test_pairing_approval_poll_and_exchange_expiry_fail_closed(service_env) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        expired_pairing, _ = create_pairing(
            session,
            device_name="Expired approval",
            device_challenge=CHALLENGE,
            capabilities=DisplayCapabilities(
                orientations=["landscape"], wake_lock=True, fullscreen=True
            ),
            pepper=PEPPER,
            now=now,
        )
        expired_pairing.household_id = household_id
        expired_pairing.preview_policy_hash = policy_hash(_policy())
        session.commit()
        expired_id = expired_pairing.id

    with factory() as session, pytest.raises(CalendarError) as approval_expired:
        pairing = session.get(type(expired_pairing), expired_id)
        approve_pairing(
            session,
            pairing=pairing,
            household_id=household_id,
            approver_user_id=owner_id,
            expected_challenge=pairing.challenge_hash,
            device_name="Expired approval",
            policy=_policy(),
            pepper=PEPPER,
            now=now + timedelta(minutes=6),
        )
    assert approval_expired.value.code == "pairing_expired"

    with factory() as session:
        pairing, _ = create_pairing(
            session,
            device_name="Expired exchange",
            device_challenge=CHALLENGE,
            capabilities=DisplayCapabilities(
                orientations=["landscape"], wake_lock=True, fullscreen=True
            ),
            pepper=PEPPER,
            now=now,
        )
        pairing.household_id = household_id
        pairing.preview_policy_hash = policy_hash(_policy())
        approve_pairing(
            session,
            pairing=pairing,
            household_id=household_id,
            approver_user_id=owner_id,
            expected_challenge=pairing.challenge_hash,
            device_name="Expired exchange",
            policy=_policy(),
            pepper=PEPPER,
            now=now,
        )
        session.commit()
        pairing_id = pairing.id

    with factory() as session:
        state, _, token = poll_pairing(
            session,
            pairing_id=pairing_id,
            device_challenge=CHALLENGE,
            pepper=PEPPER,
            now=now + timedelta(seconds=1),
        )
        assert state == "approved" and token is not None
    with factory() as session, pytest.raises(CalendarError) as poll_expired:
        poll_pairing(
            session,
            pairing_id=pairing_id,
            device_challenge=CHALLENGE,
            pepper=PEPPER,
            now=now + timedelta(minutes=3),
        )
    assert poll_expired.value.code == "pairing_expired"
    with factory() as session, pytest.raises(CalendarError) as exchange_expired:
        exchange_pairing(
            session,
            pairing_id=pairing_id,
            device_challenge=CHALLENGE,
            exchange_token=token,
            now=now + timedelta(minutes=3),
        )
    assert exchange_expired.value.code == "pairing_expired"


def test_device_challenge_accepts_only_canonical_32_byte_base64url() -> None:
    valid = base64.urlsafe_b64encode(bytes(range(32))).rstrip(b"=").decode()
    request = {
        "device_name": "Kitchen",
        "device_challenge": valid,
        "capabilities": {
            "orientations": ["landscape"],
            "wake_lock": True,
            "fullscreen": True,
        },
    }
    assert DisplayPairStartRequest.model_validate(request).device_challenge == valid

    invalid = (
        base64.urlsafe_b64encode(bytes(range(31))).rstrip(b"=").decode(),
        base64.urlsafe_b64encode(bytes(range(33))).rstrip(b"=").decode(),
        valid + "=",
        valid[:-1] + "*",
    )
    for challenge in invalid:
        with pytest.raises(ValueError):
            DisplayPairStartRequest.model_validate(
                request | {"device_challenge": challenge}
            )


def test_sleep_revoke_scope_and_module_disable_fail_before_activity(service_env) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        credentials: dict[str, str] = {}
        for name in ("Kitchen", "Hall"):
            display = CalendarDisplay(
                household_id=household_id,
                approved_by_user_id=owner_id,
                name=name,
                status="active",
                version=1,
                policy_version=1,
                policy_json=_policy().model_dump_json(),
                feed_item_salt="1" * 64,
                credential_expires_at=now + timedelta(days=30),
                created_at=now,
                updated_at=now,
            )
            session.add(display)
            session.flush()
            credential, hashed = issue_credential(display.id)
            display.credential_hash = hashed
            credentials[display.id] = credential
        session.commit()
        ids = list(credentials)

    with factory() as session, pytest.raises(CalendarError) as wrong_scope:
        authorize_and_rotate(
            session,
            requested_display_id=ids[1],
            credential=credentials[ids[0]],
            now=now + timedelta(hours=1),
        )
    assert wrong_scope.value.code == "device_revoked"
    with factory() as session:
        assert session.get(CalendarDisplay, ids[1]).last_contact_at is None
        sleeping = session.get(CalendarDisplay, ids[0])
        revoke_managed_display(
            session,
            actor=session.get(User, owner_id),
            display_id=sleeping.id,
            expected_version=sleeping.version,
            now=now + timedelta(hours=2),
        )
        session.commit()

    with factory() as session, pytest.raises(CalendarError) as wake:
        authorize_and_rotate(
            session,
            requested_display_id=ids[0],
            credential=credentials[ids[0]],
            now=now + timedelta(hours=8),
        )
    assert wake.value.code == "device_revoked"

    with factory() as session:
        hall, replacement = authorize_and_rotate(
            session,
            requested_display_id=ids[1],
            credential=credentials[ids[1]],
            now=now + timedelta(hours=2),
        )
        successful_contact = hall.last_contact_at
        successful_hash = hall.credential_hash
        session.commit()

    with factory() as session:
        ModuleService().set_household_access(
            session,
            household_id=household_id,
            module_key="calendar",
            enabled=False,
        )
        session.commit()
    with factory() as session, pytest.raises(CalendarError) as disabled:
        authorize_and_rotate(
            session,
            requested_display_id=ids[1],
            credential=replacement,
            now=now + timedelta(hours=3),
        )
    assert disabled.value.code == "device_revoked"
    with factory() as session:
        denied = session.get(CalendarDisplay, ids[1])
        assert denied.last_contact_at == successful_contact
        assert successful_hash is not None
        assert denied.status == "revoked"
        assert denied.credential_hash is None
        assert denied.previous_credential_hash is None
        assert denied.previous_credential_expires_at is None
        assert denied.credential_expires_at is None


def test_thirty_day_idle_is_terminal(service_env) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        display = CalendarDisplay(
            household_id=household_id,
            approved_by_user_id=owner_id,
            name="Idle",
            status="active",
            version=1,
            policy_version=1,
            policy_json=_policy().model_dump_json(),
            feed_item_salt="2" * 64,
            last_contact_at=now - timedelta(days=30, seconds=1),
            credential_expires_at=now + timedelta(days=1),
            created_at=now - timedelta(days=31),
            updated_at=now - timedelta(days=30),
        )
        session.add(display)
        session.flush()
        credential, hashed = issue_credential(display.id)
        display.credential_hash = hashed
        session.commit()
        display_id = display.id

    with factory() as session, pytest.raises(CalendarError) as expired:
        authorize_and_rotate(
            session,
            requested_display_id=display_id,
            credential=credential,
            now=now,
        )
    assert expired.value.code == "device_revoked"


def test_approver_household_reassignment_denies_before_credential_rotation(
    service_env,
) -> None:
    factory, household_id, _owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        approver = User(
            household_id=household_id,
            email="display-approver@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            active=True,
        )
        session.add(approver)
        session.flush()
        display = CalendarDisplay(
            household_id=household_id,
            approved_by_user_id=approver.id,
            name="Reassigned owner",
            status="active",
            version=1,
            policy_version=1,
            policy_json=_policy().model_dump_json(),
            feed_item_salt="7" * 64,
            credential_expires_at=now + timedelta(days=30),
            created_at=now,
            updated_at=now,
        )
        session.add(display)
        session.flush()
        credential, hashed = issue_credential(display.id)
        display.credential_hash = hashed
        other = household_with_owner(
            session, name="New household", timezone="Europe/Berlin"
        )
        approver.household_id = other.id
        session.commit()
        display_id = display.id

    with factory() as session, pytest.raises(CalendarError) as reassigned:
        authorize_and_rotate(
            session,
            requested_display_id=display_id,
            credential=credential,
            now=now + timedelta(minutes=1),
        )
    assert reassigned.value.code == "device_revoked"
    with factory() as session:
        denied = session.get(CalendarDisplay, display_id)
        assert denied.last_contact_at is None
        assert denied.credential_hash == hashed


def test_server_qr_contains_only_safe_verification_page() -> None:
    svg = safe_pairing_qr(
        verification_url="https://family.example/chore/calendar/displays/pair",
        request_host="family.example",
    )
    assert b"<svg" in svg
    assert b"ABCDEFGH" not in svg
    assert CHALLENGE.encode() not in svg
    assert b"token" not in svg.lower()

    with pytest.raises(CalendarError) as unsafe:
        safe_pairing_qr(
            verification_url=(
                "https://family.example/chore/calendar/displays/pair?code=ABCDEFGH"
            ),
            request_host="family.example",
        )
    assert unsafe.value.code == "validation_error"


def test_web_and_native_credentials_use_separate_protected_transports() -> None:
    credential = "display-id." + "s" * 43
    native = Response()
    set_device_credential(
        native, credential=credential, transport="native", max_age=60
    )
    assert native.headers["X-Calendar-Display-Credential"] == credential
    assert "set-cookie" not in native.headers

    web = Response()
    set_device_credential(web, credential=credential, transport="web", max_age=60)
    cookie = web.headers["set-cookie"]
    assert credential in cookie
    assert "HttpOnly" in cookie
    assert "Secure" in cookie
    assert "SameSite=strict" in cookie
    assert "Path=/chore-api/calendar/display" in cookie


def test_pairing_rate_keys_are_hashed_and_enforced(service_env) -> None:
    from sqlalchemy import select

    from app.models.calendar_display import CalendarDisplayRateAttempt

    factory, _, _ = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        for offset in range(2):
            enforce_rate_limit(
                session,
                bucket="pair_start",
                raw_key="192.0.2.9",
                pepper=PEPPER,
                limit=2,
                window=timedelta(minutes=10),
                now=now + timedelta(seconds=offset),
            )
            session.commit()
        with pytest.raises(CalendarError) as limited:
            enforce_rate_limit(
                session,
                bucket="pair_start",
                raw_key="192.0.2.9",
                pepper=PEPPER,
                limit=2,
                window=timedelta(minutes=10),
                now=now + timedelta(seconds=2),
            )
        assert limited.value.code == "rate_limited"
        stored = list(session.scalars(select(CalendarDisplayRateAttempt.key_hash)))
    assert len(stored) == 2
    assert all(value != "192.0.2.9" for value in stored)


def test_real_core_occurrences_are_fail_closed_to_screen_publication(service_env) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        owner = session.get(User, owner_id)
        assert owner is not None
        owner.created_at = datetime(2026, 12, 1, 12, tzinfo=UTC)
        session.flush()
        member = next(
            item
            for item in sync_household_members(
                session, household_id=household_id, now=now
            )
            if item.user_id == owner_id
        )
        for index, (scope, mode, title, safe_label) in enumerate(
            (
                ("family", "title", "Family meal", None),
                ("personal", "title", "Private appointment", None),
                ("selected", "safe_label", "Private pickup address", "Pickup"),
                ("selected", "hidden", "Unpublished selected event", None),
            )
        ):
            start = now + timedelta(hours=4 + index * 2)
            event_zone = ZoneInfo(
                "America/Los_Angeles" if index == 0 else "Europe/Berlin"
            )
            event = CalendarEvent(
                household_id=household_id,
                created_by_member_id=member.id,
                organizer_member_id=member.id,
                scope=scope,
                title=title,
                description="must not appear",
                private_notes="must not appear",
                place="must not appear",
                status="confirmed",
                busy_mode="busy",
                all_day=False,
                start_local=start.astimezone(event_zone).replace(tzinfo=None).isoformat(timespec="minutes"),
                end_local=(start + timedelta(hours=1)).astimezone(event_zone).replace(tzinfo=None).isoformat(timespec="minutes"),
                timezone=event_zone.key,
                start_utc=start,
                end_utc=start + timedelta(hours=1),
                screen_mode=mode,
                screen_safe_label=safe_label,
                version=1,
                created_at=now,
                updated_at=now,
            )
            session.add(event)
            session.flush()
            session.add(
                CalendarEventParticipant(
                    event_id=event.id,
                    member_id=member.id,
                    household_id=household_id,
                    role="required",
                    response="going",
                    created_at=now,
                    updated_at=now,
                )
            )
        display = CalendarDisplay(
            household_id=household_id,
            approved_by_user_id=owner_id,
            name="Wall",
            status="active",
            version=1,
            policy_version=1,
            policy_json=_policy().model_copy(
                update={"member_ids": [member.id]}
            ).model_dump_json(),
            feed_item_salt="3" * 64,
            credential_expires_at=now + timedelta(days=30),
            created_at=now,
            updated_at=now,
        )
        session.add(display)
        session.flush()
        feed, _ = current_display_feed(
            session,
            display=display,
            household_timezone="Europe/Berlin",
            now=now,
        )
        # Membership end dates are exclusive: a member removed on the display
        # day must not keep the selected-member feed alive for that day.
        member.active_until = date(2026, 12, 18)
        session.flush()
        inactive_feed, _ = current_display_feed(
            session,
            display=display,
            household_timezone="Europe/Berlin",
            now=now,
        )
        with pytest.raises(CalendarError) as inactive_policy:
            validate_policy_members(
                session,
                household_id=household_id,
                policy=_policy().model_copy(update={"member_ids": [member.id]}),
                actor=session.get(User, owner_id),
                today=date(2026, 12, 18),
            )

    rendered = feed.model_dump(mode="json")
    assert [item["safe_label"] for item in rendered["items"]] == [
        "Family meal",
        "Pickup",
    ]
    text = str(rendered["items"])
    assert "Private appointment" not in text
    assert "Private pickup address" not in text
    assert "Unpublished selected event" not in text
    assert "must not appear" not in text
    assert member.id not in text
    assert "#8b5a2b" not in str(rendered)
    assert rendered["items"][0]["start"] == "2026-12-18T17:00"
    assert inactive_policy.value.code == "validation_error"
    assert inactive_feed.items == []
    assert "member_ids" not in inactive_feed.policy.model_dump(mode="json")


def test_preview_preserves_approval_policy_and_matches_safe_feed_aggregates(
    service_env,
) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        ModuleService().set_household_access(
            session,
            household_id=household_id,
            module_key="chores",
            enabled=True,
        )
        child = Child(
            household_id=household_id,
            name="Avery",
            active=True,
            created_at=datetime(2026, 12, 1, 12, tzinfo=UTC),
        )
        session.add(child)
        session.flush()
        members = sync_household_members(
            session, household_id=household_id, now=now
        )
        child_member = next(item for item in members if item.child_id == child.id)
        owner_member = next(item for item in members if item.user_id == owner_id)
        event = CalendarEvent(
            household_id=household_id,
            created_by_member_id=owner_member.id,
            organizer_member_id=owner_member.id,
            scope="family",
            title="Museum day",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2026-12-18T16:00",
            end_local="2026-12-18T17:00",
            timezone="Europe/Berlin",
            start_utc=datetime(2026, 12, 18, 15, tzinfo=UTC),
            end_utc=datetime(2026, 12, 18, 16, tzinfo=UTC),
            screen_mode="title",
            version=1,
            created_at=now,
            updated_at=now,
        )
        session.add(event)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=event.id,
                member_id=child_member.id,
                household_id=household_id,
                role="required",
                response="going",
                created_at=now,
                updated_at=now,
            )
        )
        session.add(
            Chore(
                household_id=household_id,
                name="Water plants",
                reward_cents=25,
                start_date=date(2026, 12, 18),
                schedule_mode=ScheduleMode.ONCE,
                completion_mode=CompletionMode.PER_CHILD,
                assignment_mode=AssignmentMode.STATIC,
            )
        )
        policy = _policy().model_copy(
            update={
                "member_ids": [child_member.id],
                "layers": ["events", "chore_counts"],
            }
        )
        pairing = CalendarDisplayPairing(
            user_code_hash="u" * 64,
            challenge_hash="c" * 64,
            device_name="Kitchen",
            capabilities_json="{}",
            status="pending",
            expires_at=now + timedelta(minutes=5),
            created_at=now,
        )
        session.add(pairing)
        session.flush()
        preview = build_pairing_preview(
            session,
            pairing=pairing,
            actor=session.get(User, owner_id),
            requested_policy=policy,
            now=now,
        )
        display = CalendarDisplay(
            household_id=household_id,
            approved_by_user_id=owner_id,
            name="Kitchen",
            status="active",
            version=1,
            policy_version=1,
            policy_json=policy.model_dump_json(),
            feed_item_salt="6" * 64,
            credential_expires_at=now + timedelta(days=30),
            created_at=now,
            updated_at=now,
        )
        session.add(display)
        session.flush()
        feed, initial_etag = current_display_feed(
            session,
            display=display,
            household_timezone="Europe/Berlin",
            now=now,
        )

        ModuleService().set_household_access(
            session,
            household_id=household_id,
            module_key="chores",
            enabled=False,
        )
        without_chores, revoked_etag = current_display_feed(
            session,
            display=display,
            household_timezone="Europe/Berlin",
            now=now,
        )
        stored_policy_after_revocation = DisplayPolicy.model_validate_json(
            display.policy_json
        )
        display.policy_json = policy.model_copy(
            update={"layers": ["chore_counts"]}
        ).model_dump_json()
        with pytest.raises(CalendarError) as counts_only_denied:
            current_display_feed(
                session,
                display=display,
                household_timezone="Europe/Berlin",
                now=now,
            )

    assert preview.policy == policy
    assert pairing.preview_policy_hash == policy_hash(policy)
    assert [item.safe_label for item in preview.items] == ["Museum day"]
    assert preview.chore_counts == feed.chore_counts
    assert [(item.date, item.count) for item in preview.chore_counts or []] == [
        (date(2026, 12, 18), 1)
    ]
    assert "member_ids" not in feed.policy.model_dump(mode="json")
    assert all(item.member_accents == [] for item in feed.items)
    assert without_chores.policy.layers == ["events"]
    assert without_chores.chore_counts is None
    assert stored_policy_after_revocation == policy
    assert revoked_etag != initial_etag
    assert counts_only_denied.value.code == "device_revoked"


def test_selected_display_filter_stays_empty_before_real_member_join(
    service_env,
) -> None:
    factory, household_id, owner_id = service_env
    anchor = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        owner = session.get(User, owner_id)
        assert owner is not None
        owner.created_at = datetime(2026, 12, 1, 12, tzinfo=UTC)
        late_parent = User(
            household_id=household_id,
            email="late-display-member@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
            active=True,
            created_at=datetime(2026, 12, 19, 1, tzinfo=UTC),
        )
        session.add(late_parent)
        session.flush()
        members = sync_household_members(
            session, household_id=household_id, now=anchor
        )
        owner_member = next(item for item in members if item.user_id == owner_id)
        late_member = next(item for item in members if item.user_id == late_parent.id)
        assert late_member.active_from == date(2026, 12, 19)
        event = CalendarEvent(
            household_id=household_id,
            created_by_member_id=owner_member.id,
            organizer_member_id=owner_member.id,
            scope="selected",
            title="After joining",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2026-12-18T23:30",
            end_local="2026-12-19T00:30",
            timezone="Europe/Berlin",
            start_utc=datetime(2026, 12, 18, 22, 30, tzinfo=UTC),
            end_utc=datetime(2026, 12, 18, 23, 30, tzinfo=UTC),
            screen_mode="safe_label",
            screen_safe_label="After joining",
            version=1,
            created_at=anchor,
            updated_at=anchor,
        )
        session.add(event)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=event.id,
                member_id=late_member.id,
                household_id=household_id,
                role="required",
                response="going",
                created_at=anchor,
                updated_at=anchor,
            )
        )
        display = CalendarDisplay(
            household_id=household_id,
            approved_by_user_id=owner_id,
            name="Selected member wall",
            status="active",
            version=1,
            policy_version=1,
            policy_json=_policy().model_copy(
                update={"member_ids": [late_member.id]}
            ).model_dump_json(),
            feed_item_salt="7" * 64,
            credential_expires_at=anchor + timedelta(days=30),
            created_at=anchor,
            updated_at=anchor,
        )
        session.add(display)
        session.flush()

        before_join, _ = current_display_feed(
            session,
            display=display,
            household_timezone="Europe/Berlin",
            now=anchor,
        )
        after_join, _ = current_display_feed(
            session,
            display=display,
            household_timezone="Europe/Berlin",
            now=datetime(2026, 12, 19, 0, tzinfo=UTC),
        )

    assert before_join.items == []
    assert [item.safe_label for item in after_join.items] == ["After joining"]


def test_rotating_presets_load_week_and_six_row_month_edges(service_env) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2027, 5, 15, 10, tzinfo=UTC)
    policy = _policy().model_copy(
        update={"preset": "today", "rotate_presets": ["week", "month"]}
    )
    range_start, range_end = display_range(
        policy=policy,
        household_timezone="Europe/Berlin",
        now=now,
    )
    assert range_start == datetime(2027, 4, 30, 22, tzinfo=UTC)
    assert range_end == datetime(2027, 5, 31, 22, tzinfo=UTC)

    with factory() as session:
        member = next(
            item
            for item in sync_household_members(session, household_id=household_id)
            if item.user_id == owner_id
        )

        def add_event(title: str, start: datetime, end: datetime, *, all_day=False):
            zone = ZoneInfo("Europe/Berlin")
            event = CalendarEvent(
                household_id=household_id,
                created_by_member_id=member.id,
                organizer_member_id=member.id,
                scope="family",
                title=title,
                status="confirmed",
                busy_mode="busy",
                all_day=all_day,
                start_local=(
                    start.astimezone(zone).date().isoformat()
                    if all_day
                    else start.astimezone(zone).replace(tzinfo=None).isoformat(timespec="minutes")
                ),
                end_local=(
                    end.astimezone(zone).date().isoformat()
                    if all_day
                    else end.astimezone(zone).replace(tzinfo=None).isoformat(timespec="minutes")
                ),
                timezone="Europe/Berlin",
                start_utc=start,
                end_utc=end,
                screen_mode="title",
                version=1,
                created_at=now,
                updated_at=now,
            )
            session.add(event)
            session.flush()
            session.add(
                CalendarEventParticipant(
                    event_id=event.id,
                    member_id=member.id,
                    household_id=household_id,
                    role="required",
                    response="going",
                    created_at=now,
                    updated_at=now,
                )
            )

        add_event(
            "Before month boundary",
            datetime(2027, 4, 29, 22, tzinfo=UTC),
            datetime(2027, 4, 30, 22, tzinfo=UTC),
            all_day=True,
        )
        add_event(
            "Month first day",
            datetime(2027, 5, 1, 8, tzinfo=UTC),
            datetime(2027, 5, 1, 9, tzinfo=UTC),
        )
        add_event(
            "All-day exclusive end",
            datetime(2027, 5, 14, 22, tzinfo=UTC),
            datetime(2027, 5, 16, 22, tzinfo=UTC),
            all_day=True,
        )
        add_event(
            "Week edge",
            datetime(2027, 5, 21, 8, tzinfo=UTC),
            datetime(2027, 5, 21, 9, tzinfo=UTC),
        )
        add_event(
            "Month sixth row",
            datetime(2027, 5, 31, 8, tzinfo=UTC),
            datetime(2027, 5, 31, 9, tzinfo=UTC),
        )
        add_event(
            "After month boundary",
            datetime(2027, 5, 31, 22, tzinfo=UTC),
            datetime(2027, 5, 31, 23, tzinfo=UTC),
        )
        display = CalendarDisplay(
            household_id=household_id,
            approved_by_user_id=owner_id,
            name="Rotating wall",
            status="active",
            version=1,
            policy_version=1,
            policy_json=policy.model_dump_json(),
            feed_item_salt="5" * 64,
            credential_expires_at=now + timedelta(days=30),
            created_at=now,
            updated_at=now,
        )
        session.add(display)
        session.flush()
        feed, _ = current_display_feed(
            session,
            display=display,
            household_timezone="Europe/Berlin",
            now=now,
        )

    assert [item.safe_label for item in feed.items] == [
        "Month first day",
        "All-day exclusive end",
        "Week edge",
        "Month sixth row",
    ]
    all_day = next(
        item for item in feed.items if item.safe_label == "All-day exclusive end"
    )
    assert all_day.start == date(2027, 5, 15)
    assert all_day.end == date(2027, 5, 17)


def test_credential_rotation_has_bounded_response_loss_recovery(service_env) -> None:
    factory, household_id, owner_id = service_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    with factory() as session:
        display = CalendarDisplay(
            household_id=household_id,
            approved_by_user_id=owner_id,
            name="Rotation",
            status="active",
            version=1,
            policy_version=1,
            policy_json=_policy().model_dump_json(),
            feed_item_salt="4" * 64,
            credential_expires_at=now + timedelta(days=30),
            created_at=now,
            updated_at=now,
        )
        session.add(display)
        session.flush()
        original, hashed = issue_credential(display.id)
        display.credential_hash = hashed
        session.commit()
        display_id = display.id

    with factory() as session:
        _, replacement = authorize_and_rotate(
            session,
            requested_display_id=display_id,
            credential=original,
            now=now,
        )
        session.commit()
    with factory() as session:
        _, second_replacement = authorize_and_rotate(
            session,
            requested_display_id=display_id,
            credential=original,
            now=now + timedelta(seconds=10),
        )
        session.commit()
    assert replacement != second_replacement

    with factory() as session, pytest.raises(CalendarError) as replayed_old:
        authorize_and_rotate(
            session,
            requested_display_id=display_id,
            credential=original,
            now=now + timedelta(seconds=20),
        )
    assert replayed_old.value.code == "device_revoked"

    with factory() as session:
        authorize_and_rotate(
            session,
            requested_display_id=display_id,
            credential=replacement,
            now=now + timedelta(seconds=30),
        )
