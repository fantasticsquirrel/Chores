from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
import json

import pytest
from fastapi import Response
from sqlalchemy import select

from app.api import calendar_ics as ics_api
from app.config import get_settings
from app.db import get_session_factory, initialize_database
from app.models.calendar import CalendarEvent
from app.models.calendar_ics import CalendarIcsImportPreview
from app.models.enums import UserRole
from app.models.identity import Child, User
from app.schemas.calendar import EventChanges
from app.schemas.calendar_ics import IcsCommitRequest, IcsExportRequest
from app.services.calendar.access import CalendarError, actor_member
from app.services.calendar.ics import (
    MAX_ACTIVE_PREVIEWS,
    commit_ics_import_no_commit,
    export_ics,
    preview_ics_import,
)
from app.services.calendar.export_consent import (
    update_child_export_consent_no_commit,
)
from app.services.calendar.events import update_with_scope_no_commit
from app.services.calendar.ics_parse import parse_ics
from app.services.calendar.writing import create_event_no_commit
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@pytest.fixture
def ics_env(tmp_path_factory: pytest.TempPathFactory):
    environment = pytest.MonkeyPatch()
    tmp_path = tmp_path_factory.mktemp("calendar-ics")
    environment.setenv("APP_ENV", "test")
    environment.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'ics.sqlite'}")
    environment.setenv("SECRET_KEY", "i" * 32)
    get_settings.cache_clear()
    # Importing the ICS model above registers its table for isolated create_all.
    initialize_database(get_settings())
    factory = get_session_factory(get_settings().database_url)
    with factory() as session:
        household = household_with_owner(
            session, name="ICS household", timezone="Europe/Berlin"
        )
        other = household_with_owner(session, name="Other", timezone="UTC")
        child = Child(household_id=household.id, name="Mira", active=True)
        session.add(child)
        session.flush()
        parent = User(
            household_id=household.id,
            email="ics-parent@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        child_user = User(
            household_id=household.id,
            child_id=child.id,
            email="ics-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
        )
        outsider = User(
            household_id=other.id,
            email="ics-outsider@example.test",
            password_hash="unused",
            role=UserRole.PARENT,
        )
        session.add_all((parent, child_user, outsider))
        session.flush()
        modules = ModuleService()
        modules.ensure_catalog(session)
        modules.set_household_access(
            session, household_id=household.id, module_key="calendar", enabled=True
        )
        modules.set_household_access(
            session, household_id=other.id, module_key="calendar", enabled=True
        )
        session.commit()
        ids = (parent.id, child_user.id, outsider.id)
    yield factory, ids
    environment.undo()


def _calendar(*components: str, method: str | None = None) -> bytes:
    method_line = f"METHOD:{method}\r\n" if method else ""
    return (
        "BEGIN:VCALENDAR\r\n"
        "VERSION:2.0\r\n"
        "PRODID:-//Tests//Calendar ICS//EN\r\n"
        f"{method_line}"
        + "".join(components)
        + "END:VCALENDAR\r\n"
    ).encode()


def _event(
    *,
    uid: str = "stable-1@example.test",
    summary: str = "Piano lesson",
    extra: str = "",
) -> str:
    return (
        "BEGIN:VEVENT\r\n"
        f"UID:{uid}\r\n"
        "DTSTAMP:20261218T100000Z\r\n"
        "DTSTART;TZID=Europe/Berlin:20270104T153000\r\n"
        "DTEND;TZID=Europe/Berlin:20270104T163000\r\n"
        f"SUMMARY:{summary}\r\n"
        f"{extra}"
        "END:VEVENT\r\n"
    )


def _selection(preview, *, action: str = "create", publish: bool = False) -> list[dict]:
    return [
        {
            "item_id": preview.items[0]["id"],
            "action": action,
            "timezone": None,
            "publish": publish,
        }
    ]


class _AsyncUpload:
    def __init__(self, content: bytes) -> None:
        self.content = content

    async def read(self, size: int) -> bytes:
        return self.content[:size]

    async def close(self) -> None:
        return None


def test_ics_dst_overlap_is_explicit_and_gap_is_visibly_rejected() -> None:
    overlap = _event().replace(
        "20270104T153000", "20271031T023000"
    ).replace("20270104T163000", "20271031T033000")
    parsed = parse_ics(_calendar(overlap), default_timezone="Europe/Berlin")
    assert parsed.items[0]["time"]["start_offset_choice"] == "earlier"
    assert any("ambiguous" in value.lower() for value in parsed.items[0]["warnings"])

    gap = _event().replace(
        "20270104T153000", "20270328T023000"
    ).replace("20270104T163000", "20270328T033000")
    rejected = parse_ics(_calendar(gap), default_timezone="Europe/Berlin")
    assert rejected.items == []
    assert rejected.skipped == [
        {
            "component_index": 1,
            "reason": "Start time is not a real local time in Europe/Berlin.",
        }
    ]


def test_preview_is_bounded_rejects_invitations_and_exposes_exception_handling(
    ics_env,
) -> None:
    factory, (parent_id, _, _) = ics_env
    recurring = _event(
        extra=(
            "RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=MO\r\n"
            "EXDATE;TZID=Europe/Berlin:20270111T153000\r\n"
            "ATTENDEE:mailto:someone@example.test\r\n"
            "URL:https://example.test/never-fetched\r\n"
        )
    )
    cancelled = (
        "BEGIN:VEVENT\r\n"
        "UID:stable-1@example.test\r\n"
        "RECURRENCE-ID;TZID=Europe/Berlin:20270118T153000\r\n"
        "DTSTAMP:20261218T100000Z\r\n"
        "DTSTART;TZID=Europe/Berlin:20270118T153000\r\n"
        "DTEND;TZID=Europe/Berlin:20270118T163000\r\n"
        "SUMMARY:Piano lesson\r\n"
        "STATUS:CANCELLED\r\n"
        "END:VEVENT\r\n"
    )
    moved = (
        "BEGIN:VEVENT\r\n"
        "UID:stable-1@example.test\r\n"
        "RECURRENCE-ID;TZID=Europe/Berlin:20270125T153000\r\n"
        "DTSTAMP:20261218T100000Z\r\n"
        "DTSTART;TZID=Europe/Berlin:20270125T173000\r\n"
        "DTEND;TZID=Europe/Berlin:20270125T183000\r\n"
        "SUMMARY:Moved piano lesson\r\n"
        "END:VEVENT\r\n"
    )
    with factory() as session:
        parent = session.get(User, parent_id)
        preview = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(recurring, cancelled, moved),
            operation_id="preview-recurring",
            default_timezone="Europe/Berlin",
        )
        assert preview.items[0]["recurrence"]["frequency"] == "weekly"
        assert preview.items[0]["recurrence"]["end"] == {
            "kind": "after_count",
            "count": 4,
        }
        assert preview.items[0]["exception_count"] == 3
        assert preview.items[0]["recurrence"]["excluded_dates"] == [
            "2027-01-11",
            "2027-01-18",
        ]
        assert any("attendee" in warning.lower() for warning in preview.items[0]["warnings"])
        assert preview.skipped == [
            {
                "component_index": 3,
                "reason": "Moved recurrence exceptions are not supported.",
            }
        ]

        with pytest.raises(CalendarError) as invitation:
            preview_ics_import(
                session,
                identity=parent,
                payload=_calendar(_event(), method="REQUEST"),
                operation_id="preview-invitation",
                default_timezone="Europe/Berlin",
            )
        assert invitation.value.code == "unsupported_ics"

        with pytest.raises(CalendarError) as too_large:
            preview_ics_import(
                session,
                identity=parent,
                payload=b"x" * (2 * 1024 * 1024 + 1),
                operation_id="preview-too-large",
                default_timezone="Europe/Berlin",
            )
        assert too_large.value.code == "file_too_large"

        with pytest.raises(CalendarError) as too_many:
            preview_ics_import(
                session,
                identity=parent,
                payload=_calendar(
                    *[_event(uid=f"component-{index}@example.test") for index in range(1001)]
                ),
                operation_id="preview-too-many",
                default_timezone="Europe/Berlin",
            )
        assert too_many.value.code == "import_too_large"

        unknown_zone = _calendar(
            _event().replace("Europe/Berlin", "Mars/Olympus")
        )
        unknown_preview = preview_ics_import(
            session,
            identity=parent,
            payload=unknown_zone,
            operation_id="preview-unknown-zone",
            default_timezone="Europe/Berlin",
        )
        assert unknown_preview.timezone_choices_required == [
            {
                "source_tzid": "Mars/Olympus",
                "candidates": ["Europe/Berlin"],
            }
        ]
        assert unknown_preview.items[0]["source_tzid"] == "Mars/Olympus"
        with pytest.raises(CalendarError) as missing_choice:
            commit_ics_import_no_commit(
                session,
                identity=parent,
                preview_id=unknown_preview.id,
                operation_id="commit-unknown-zone",
                selections=_selection(unknown_preview),
            )
        assert missing_choice.value.code == "validation_error"
        stored_preview = session.get(CalendarIcsImportPreview, unknown_preview.id)
        assert stored_preview.committed_at is None
        accepted = commit_ics_import_no_commit(
            session,
            identity=parent,
            preview_id=unknown_preview.id,
            operation_id="commit-unknown-zone",
            selections=[
                {
                    **_selection(unknown_preview)[0],
                    "timezone": "Europe/Berlin",
                }
            ],
        )
        assert len(accepted.created_event_ids) == 1


def test_preview_commit_is_owner_bound_expiring_replay_safe_and_deduplicated(
    ics_env,
) -> None:
    factory, (parent_id, _, outsider_id) = ics_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    payload = _calendar(_event())
    with factory() as session:
        parent = session.get(User, parent_id)
        preview = preview_ics_import(
            session,
            identity=parent,
            payload=payload,
            operation_id="preview-once",
            default_timezone="Europe/Berlin",
            now=now,
        )
        replay = preview_ics_import(
            session,
            identity=parent,
            payload=payload,
            operation_id="preview-once",
            default_timezone="Europe/Berlin",
            now=now,
        )
        assert replay.id == preview.id
        session.commit()

    with factory() as session:
        outsider = session.get(User, outsider_id)
        with pytest.raises(CalendarError) as hidden:
            commit_ics_import_no_commit(
                session,
                identity=outsider,
                preview_id=preview.id,
                operation_id="foreign-commit",
                selections=_selection(preview),
                now=now,
            )
        assert hidden.value.code == "not_found"

    with factory() as session:
        parent = session.get(User, parent_id)
        result = commit_ics_import_no_commit(
            session,
            identity=parent,
            preview_id=preview.id,
            operation_id="commit-once",
            selections=_selection(preview),
            now=now,
        )
        assert len(result.created_event_ids) == 1
        assert result.replayed is False
        same = commit_ics_import_no_commit(
            session,
            identity=parent,
            preview_id=preview.id,
            operation_id="commit-once",
            selections=_selection(preview),
            now=now,
        )
        assert same.created_event_ids == result.created_event_ids
        assert same.replayed is True
        session.commit()

    with factory() as session:
        parent = session.get(User, parent_id)
        second = preview_ics_import(
            session,
            identity=parent,
            payload=payload,
            operation_id="preview-again",
            default_timezone="Europe/Berlin",
            now=now,
        )
        assert second.items[0]["duplicate"] is True
        assert second.items[0]["action"] == "review_update"
        with pytest.raises(CalendarError) as substituted:
            commit_ics_import_no_commit(
                session,
                identity=parent,
                preview_id=second.id,
                operation_id="commit-again",
                selections=_selection(second, action="create"),
                now=now,
            )
        assert substituted.value.code == "validation_error"
        duplicate_skip = commit_ics_import_no_commit(
            session,
            identity=parent,
            preview_id=second.id,
            operation_id="commit-again",
            selections=_selection(second, action="skip"),
            now=now,
        )
        assert duplicate_skip.created_event_ids == []
        assert duplicate_skip.skipped_count == 1
        assert len(list(session.scalars(select(CalendarEvent)))) == 1

        expired = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid="expires@example.test")),
            operation_id="preview-expired",
            default_timezone="Europe/Berlin",
            now=now,
        )
        with pytest.raises(CalendarError) as stale:
            commit_ics_import_no_commit(
                session,
                identity=parent,
                preview_id=expired.id,
                operation_id="commit-expired",
                selections=_selection(expired),
                now=now + timedelta(minutes=16),
            )
        assert stale.value.code == "not_found"


def test_reviewed_update_is_preview_version_pinned_and_preserves_private_policy(
    ics_env,
) -> None:
    factory, (parent_id, _, _) = ics_env
    uid = "reviewed-update@example.test"
    with factory() as session:
        parent = session.get(User, parent_id)
        initial = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid=uid, summary="Original title")),
            operation_id="review-create-preview",
            default_timezone="Europe/Berlin",
        )
        created = commit_ics_import_no_commit(
            session,
            identity=parent,
            preview_id=initial.id,
            operation_id="review-create-commit",
            selections=_selection(initial),
        )
        event = session.get(CalendarEvent, created.created_event_ids[0])
        event.private_notes = "Keep private"
        event.reminder_rules_json = '[{"kind":"at_start","channels":["in_app"]}]'
        event.screen_mode = "safe_label"
        event.screen_safe_label = "Private appointment"
        session.commit()

    with factory() as session:
        parent = session.get(User, parent_id)
        reviewed = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid=uid, summary="Reviewed title")),
            operation_id="review-update-preview",
            default_timezone="Europe/Berlin",
        )
        assert reviewed.items[0]["duplicate"] is True
        assert reviewed.items[0]["action"] == "review_update"
        assert "duplicate_event_id" not in reviewed.items[0]
        updated = commit_ics_import_no_commit(
            session,
            identity=parent,
            preview_id=reviewed.id,
            operation_id="review-update-commit",
            selections=_selection(reviewed, action="review_update", publish=True),
        )
        event = session.get(CalendarEvent, updated.updated_event_ids[0])
        assert event.title == "Reviewed title"
        assert event.scope == "personal"
        assert event.private_notes == "Keep private"
        assert event.reminder_rules_json == '[{"kind":"at_start","channels":["in_app"]}]'
        assert event.screen_mode == "safe_label"
        assert event.screen_safe_label == "Private appointment"
        session.commit()

    with factory() as session:
        parent = session.get(User, parent_id)
        stale = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid=uid, summary="Must not overwrite")),
            operation_id="review-stale-preview",
            default_timezone="Europe/Berlin",
        )
        event = session.get(CalendarEvent, updated.updated_event_ids[0])
        event.title = "Concurrent edit"
        event.version += 1
        session.commit()

    with factory() as session:
        parent = session.get(User, parent_id)
        with pytest.raises(CalendarError) as changed:
            commit_ics_import_no_commit(
                session,
                identity=parent,
                preview_id=stale.id,
                operation_id="review-stale-commit",
                selections=_selection(stale, action="review_update"),
            )
        assert changed.value.code == "stale_version"
        event = session.get(CalendarEvent, updated.updated_event_ids[0])
        assert event.title == "Concurrent edit"

    with factory() as session:
        parent = session.get(User, parent_id)
        permission_preview = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid=uid, summary="Permission changed")),
            operation_id="review-permission-preview",
            default_timezone="Europe/Berlin",
        )
        ModuleService().set_user_access(
            session,
            parent,
            "calendar",
            can_view=True,
            can_manage=False,
        )
        session.commit()

    with factory() as session:
        parent = session.get(User, parent_id)
        with pytest.raises(CalendarError) as forbidden:
            commit_ics_import_no_commit(
                session,
                identity=parent,
                preview_id=permission_preview.id,
                operation_id="review-permission-commit",
                selections=_selection(permission_preview, action="review_update"),
            )
        assert forbidden.value.code == "forbidden"


def test_preview_quota_and_expiry_remove_abandoned_normalized_content(
    ics_env,
) -> None:
    factory, (parent_id, _, _) = ics_env
    now = datetime(2026, 12, 18, 12, tzinfo=UTC)
    preview_ids: list[str] = []
    with factory() as session:
        parent = session.get(User, parent_id)
        for index in range(MAX_ACTIVE_PREVIEWS):
            preview = preview_ics_import(
                session,
                identity=parent,
                payload=_calendar(
                    _event(
                        uid=f"quota-{index}@example.test",
                        summary=f"Abandoned title {index}",
                    )
                ),
                operation_id=f"quota-preview-{index}",
                default_timezone="Europe/Berlin",
                now=now,
            )
            preview_ids.append(preview.id)
        session.commit()

    with factory() as session:
        parent = session.get(User, parent_id)
        with pytest.raises(CalendarError) as limited:
            preview_ics_import(
                session,
                identity=parent,
                payload=_calendar(_event(uid="quota-overflow@example.test")),
                operation_id="quota-preview-overflow",
                default_timezone="Europe/Berlin",
                now=now,
            )
        assert limited.value.code == "import_preview_limit"

    with factory() as session:
        parent = session.get(User, parent_id)
        replacement = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid="quota-after-expiry@example.test")),
            operation_id="quota-preview-after-expiry",
            default_timezone="Europe/Berlin",
            now=now + timedelta(minutes=16),
        )
        session.commit()
        assert replacement.id not in preview_ids
        remaining_old = session.scalar(
            select(CalendarIcsImportPreview.id).where(
                CalendarIcsImportPreview.id.in_(preview_ids)
            )
        )
        assert remaining_old is None


def test_inaccessible_duplicate_exposes_no_identity_and_permission_loss_blocks_update(
    ics_env,
) -> None:
    factory, (parent_id, _, _) = ics_env
    uid = "private-duplicate@example.test"
    with factory() as session:
        parent = session.get(User, parent_id)
        owner = session.scalar(
            select(User).where(
                User.household_id == parent.household_id,
                User.id != parent.id,
                User.role.in_((UserRole.PARENT_ADMIN, UserRole.PARENT)),
            )
        )
        seed = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid=uid, summary="Imported private title")),
            operation_id="private-duplicate-seed",
            default_timezone="Europe/Berlin",
        )
        stored = session.get(CalendarIcsImportPreview, seed.id)
        source_uid = json.loads(stored.preview_json)["items"][0]["source_uid"]
        owner_member = actor_member(session, owner)
        hidden = create_event_no_commit(
            session,
            identity=owner,
            data={
                "title": "Other parent's private event",
                "scope": "personal",
                "time": {
                    "all_day": False,
                    "start": "2027-01-04T15:30",
                    "end": "2027-01-04T16:30",
                    "timezone": "Europe/Berlin",
                },
                "organizer_member_id": owner_member.id,
                "viewer_member_ids": [],
                "participants": [],
                "guests": [],
                "tags": [],
                "busy_mode": "busy",
                "recurrence": None,
                "transport_legs": [],
                "resource_reservations": [],
                "reminder_rules": [],
                "screen_publication": {"mode": "hidden"},
                "source_links": [],
            },
        )
        hidden.source_uid = source_uid
        session.commit()

    with factory() as session:
        parent = session.get(User, parent_id)
        preview = preview_ics_import(
            session,
            identity=parent,
            payload=_calendar(_event(uid=uid, summary="Imported private title")),
            operation_id="private-duplicate-review",
            default_timezone="Europe/Berlin",
        )
        item = preview.items[0]
        assert item["duplicate"] is True
        assert item["action"] == "skip"
        assert "duplicate_event_id" not in item
        assert "duplicate_event_version" not in item
        assert "source_uid" not in item
        with pytest.raises(CalendarError) as blocked:
            commit_ics_import_no_commit(
                session,
                identity=parent,
                preview_id=preview.id,
                operation_id="private-duplicate-commit",
                selections=_selection(preview, action="review_update"),
            )
        assert blocked.value.code == "validation_error"


def test_export_is_authorized_stable_and_child_limited_to_own_personal_plans(
    ics_env,
) -> None:
    factory, (parent_id, child_id, _) = ics_env
    with factory() as session:
        parent = session.get(User, parent_id)
        child = session.get(User, child_id)
        parent_member = actor_member(session, parent)
        child_member = actor_member(session, child)
        own_child_event = create_event_no_commit(
            session,
            identity=child,
            data={
                "title": "My quiet study",
                "scope": "personal",
                "time": {
                    "all_day": False,
                    "start": "2027-01-05T16:00",
                    "end": "2027-01-05T17:00",
                    "timezone": "Europe/Berlin",
                },
                "organizer_member_id": child_member.id,
                "viewer_member_ids": [],
                "participants": [],
                "guests": [],
                "description": "Visible description",
                "private_notes": "Never export this",
                "tags": [],
                "busy_mode": "busy",
                "recurrence": {
                    "frequency": "weekly",
                    "interval": 1,
                    "weekdays": ["TU"],
                    "month_days": [],
                    "months": [],
                    "end": {"kind": "after_count", "count": 10},
                    "nonexistent_time": "skip",
                    "ambiguous_time": "earlier",
                    "short_month": "skip",
                    "leap_day": "leap_years_only",
                    "excluded_dates": [],
                    "additional_dates": [],
                },
                "transport_legs": [],
                "resource_reservations": [],
                "reminder_rules": [],
                "screen_publication": {"mode": "hidden"},
                "source_links": [],
            },
        )
        family_event = create_event_no_commit(
            session,
            identity=parent,
            data={
                "title": "Family dinner",
                "scope": "family",
                "time": {
                    "all_day": False,
                    "start": "2027-01-06T18:00",
                    "end": "2027-01-06T19:00",
                    "timezone": "Europe/Berlin",
                },
                "organizer_member_id": parent_member.id,
                "viewer_member_ids": [],
                "participants": [],
                "guests": [],
                "tags": [],
                "busy_mode": "busy",
                "recurrence": None,
                "transport_legs": [],
                "resource_reservations": [],
                "reminder_rules": [],
                "screen_publication": {"mode": "hidden"},
                "source_links": [],
            },
        )
        update_with_scope_no_commit(
            session,
            event=own_child_event,
            identity=child,
            changes=EventChanges(title="Moved study session"),
            expected_version=1,
            edit_scope="occurrence",
            original_occurrence_key="2027-01-12T16:00",
        )
        session.commit()

        with pytest.raises(CalendarError) as child_import:
            preview_ics_import(
                session,
                identity=child,
                payload=_calendar(_event(uid="child-import@example.test")),
                operation_id="child-import",
                default_timezone="Europe/Berlin",
            )
        assert child_import.value.code == "forbidden"

        with pytest.raises(CalendarError) as no_consent:
            export_ics(
                session,
                identity=child,
                range_start=datetime(2027, 1, 1, tzinfo=UTC),
                range_end=datetime(2027, 2, 1, tzinfo=UTC),
                timezone="Europe/Berlin",
            )
        assert no_consent.value.code == "export_consent_required"
        update_child_export_consent_no_commit(
            session,
            actor=parent,
            member_id=child_member.id,
            expected_version=0,
            enabled=True,
        )
        session.commit()

        child_bytes = export_ics(
            session,
            identity=child,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
            timezone="Europe/Berlin",
        )
        child_text = child_bytes.decode()
        assert "My quiet study" in child_text
        assert "Moved study session" in child_text
        assert "Family dinner" not in child_text
        assert "Visible description" not in child_text
        assert "Never export this" not in child_text
        assert "VALARM" not in child_text
        assert "RRULE" not in child_text
        assert child_text.count("BEGIN:VEVENT") == 4
        assert "20270202" not in child_text
        with pytest.raises(CalendarError) as child_family:
            export_ics(
                session,
                identity=child,
                range_start=datetime(2027, 1, 1, tzinfo=UTC),
                range_end=datetime(2027, 2, 1, tzinfo=UTC),
                timezone="Europe/Berlin",
                event_ids=[family_event.id],
                filters={"scopes": ["personal"]},
            )
        assert child_family.value.code == "forbidden"
        with pytest.raises(CalendarError) as child_filter_escape:
            export_ics(
                session,
                identity=child,
                range_start=datetime(2027, 1, 1, tzinfo=UTC),
                range_end=datetime(2027, 2, 1, tzinfo=UTC),
                timezone="Europe/Berlin",
                filters={"scopes": ["family"], "layers": ["events"]},
            )
        assert child_filter_escape.value.code == "forbidden"

        revoked = update_child_export_consent_no_commit(
            session,
            actor=parent,
            member_id=child_member.id,
            expected_version=1,
            enabled=False,
        )
        assert revoked["allowed"] is False
        session.commit()
        with pytest.raises(CalendarError) as revoked_one_call_later:
            export_ics(
                session,
                identity=child,
                range_start=datetime(2027, 1, 1, tzinfo=UTC),
                range_end=datetime(2027, 2, 1, tzinfo=UTC),
                timezone="Europe/Berlin",
            )
        assert revoked_one_call_later.value.code == "export_consent_required"

        parent_bytes = export_ics(
            session,
            identity=parent,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
            timezone="Europe/Berlin",
            event_ids=[own_child_event.id, family_event.id],
        )
        first = parent_bytes.decode()
        second = export_ics(
            session,
            identity=parent,
            range_start=datetime(2027, 1, 1, tzinfo=UTC),
            range_end=datetime(2027, 2, 1, tzinfo=UTC),
            timezone="Europe/Berlin",
            event_ids=[own_child_event.id, family_event.id],
        ).decode()
        assert "My quiet study" in first and "Family dinner" in first
        assert "RRULE" in first
        assert sorted(line for line in first.splitlines() if line.startswith("UID:")) == sorted(
            line for line in second.splitlines() if line.startswith("UID:")
        )
        assert own_child_event.id not in first
        assert family_event.id not in first
        assert f"ics:{parent.id}:" not in first


def test_http_export_honors_member_school_and_location_filters(ics_env) -> None:
    factory, (parent_id, child_id, _) = ics_env
    with factory() as session:
        parent = session.get(User, parent_id)
        child = session.get(User, child_id)
        child_member = actor_member(session, child)
        parent_member = actor_member(session, parent)

        def create_filtered_event(
            title: str, member_id: str, place: str, start: str
        ) -> CalendarEvent:
            event = create_event_no_commit(
                session,
                identity=parent,
                data={
                    "title": title,
                    "scope": "family",
                    "time": {
                        "all_day": False,
                        "start": start,
                        "end": start[:11] + f"{int(start[11:13]) + 1:02d}:00",
                        "timezone": "Europe/Berlin",
                    },
                    "organizer_member_id": parent_member.id,
                    "viewer_member_ids": [],
                    "participants": [
                        {
                            "member_id": member_id,
                            "role": "required",
                        }
                    ],
                    "guests": [],
                    "place": place,
                    "tags": [],
                    "busy_mode": "busy",
                    "recurrence": None,
                    "transport_legs": [],
                    "resource_reservations": [],
                    "reminder_rules": [],
                    "screen_publication": {"mode": "hidden"},
                    "source_links": [],
                },
            )
            event.school_link_json = (
                '{"student_member_ids":["'
                + child_member.id
                + '"],"subject_ids":[]}'
            )
            return event

        create_filtered_event(
            "Matching school plan",
            child_member.id,
            "West Library",
            "2027-01-08T10:00",
        )
        create_filtered_event(
            "Wrong member",
            parent_member.id,
            "West Library",
            "2027-01-09T10:00",
        )
        create_filtered_event(
            "Wrong location",
            child_member.id,
            "Science Museum",
            "2027-01-10T10:00",
        )
        session.commit()

        response = ics_api.export_calendar(
            payload=IcsExportRequest.model_validate(
                {
                    "operation_id": "filtered-http-export",
                    "start": "2027-01-01",
                    "end": "2027-02-01",
                    "timezone": "Europe/Berlin",
                    "filter": {
                        "member_ids": [child_member.id],
                        "member_match": "any",
                        "include_visible_to": False,
                        "layers": ["events", "chores"],
                        "scopes": ["family"],
                        "tags": [],
                        "statuses": ["confirmed"],
                        "busy_modes": ["busy"],
                        "conflict": False,
                        "location_query": "library",
                        "homeschool_only": True,
                        "show_completed_chores": True,
                    },
                    "include_cancelled": False,
                }
            ),
            actor=parent,
            session=session,
        )
    exported = response.body.decode()
    assert "Matching school plan" in exported
    assert "Wrong member" not in exported
    assert "Wrong location" not in exported


def test_ics_http_preview_commit_and_attachment_contract(ics_env) -> None:
    factory, (parent_id, _, _) = ics_env
    with factory() as session:
        parent = session.get(User, parent_id)
        preview_response = Response()
        preview_body = asyncio.run(
            ics_api.import_preview(
                file=_AsyncUpload(
                    _calendar(
                        _event(uid="http@example.test", summary="HTTP piano lesson")
                        .replace("20270104T153000", "20270104T003000")
                        .replace("20270104T163000", "20270104T013000")
                    )
                ),
                operation_id="http-preview",
                default_timezone="Europe/Berlin",
                response=preview_response,
                actor=parent,
                session=session,
            )
        )
    assert preview_response.headers["cache-control"] == "private, no-store"
    preview = preview_body["preview"]
    with factory() as session:
        parent = session.get(User, parent_id)
        commit_response = Response()
        commit = ics_api.import_commit(
            preview_id=preview["id"],
            payload=IcsCommitRequest.model_validate(
                {
                    "operation_id": "http-commit",
                    "selections": [
                        {
                            "item_id": preview["items"][0]["id"],
                            "action": "create",
                            "publish": False,
                        }
                    ],
                }
            ),
            response=commit_response,
            actor=parent,
            session=session,
        )
    assert len(commit["result"]["created_event_ids"]) == 1
    assert commit["affected_dates"] == ["2027-01-04"]

    with factory() as session:
        parent = session.get(User, parent_id)
        exported = ics_api.export_calendar(
            payload=IcsExportRequest.model_validate(
                {
                    "operation_id": "http-export",
                    "start": "2027-01-01",
                    "end": "2027-02-01",
                    "timezone": "Europe/Berlin",
                    "filter": {
                        "member_ids": [],
                        "member_match": "any",
                        "include_visible_to": False,
                        "layers": ["events"],
                        "scopes": [],
                        "tags": [],
                        "statuses": [],
                        "busy_modes": [],
                        "homeschool_only": False,
                        "show_completed_chores": False,
                    },
                    "include_cancelled": False,
                }
            ),
            actor=parent,
            session=session,
        )
    assert exported.headers["content-type"].startswith("text/calendar")
    assert exported.headers["content-disposition"] == 'attachment; filename="family-calendar.ics"'
    assert exported.headers["cache-control"] == "private, no-store"
    assert b"HTTP piano lesson" in exported.body
    assert b"UID:http@example.test" not in exported.body
