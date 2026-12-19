from __future__ import annotations

from copy import deepcopy
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
from types import SimpleNamespace

from sqlalchemy import select

from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarMutationReceipt,
)
from app.models.identity import User
from app.services.calendar.access import actor_member
from test_calendar_core_api import (
    _child_member,
    _event_payload,
    _login,
    _members,
    _self_member,
    calendar_env,
)


def _personal_payload(member_id: str, *, operation_id: str, title: str) -> dict:
    payload = _event_payload(member_id, member_id)
    payload["operation_id"] = operation_id
    payload["event"].update(
        {
            "title": title,
            "scope": "personal",
            "viewer_member_ids": [],
            "private_notes": f"private:{title}",
        }
    )
    return payload


def _delete(client, headers: dict[str, str], event: dict, operation_id: str) -> dict:
    response = client.request(
        "DELETE",
        f"/chore-api/calendar/events/{event['id']}",
        headers=headers,
        json={
            "operation_id": operation_id,
            "expected_version": event["version"],
            "edit_scope": "series",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["result"]


def _restore_body(
    deleted: dict, *, operation_id: str, token: str | None = None
) -> dict:
    body = {
        "operation_id": operation_id,
        "expected_version": deleted["version"],
        "edit_scope": deleted["edit_scope"],
        "original_occurrence_key": deleted["original_occurrence_key"],
    }
    if token is not None:
        body["conflict_acknowledgement_token"] = token
    return body


def _restore(client, headers: dict[str, str], deleted: dict, body: dict):
    return client.post(
        f"/chore-api/calendar/events/{deleted['event_id']}/restore",
        headers=headers,
        json=body,
    )


def _add_conflicting_event(factory, ids: dict, member_id: str) -> str:
    with factory() as session:
        parent = session.get(User, ids["parent"])
        parent_member = actor_member(session, parent)
        event = CalendarEvent(
            household_id=ids["household"],
            created_by_member_id=parent_member.id,
            organizer_member_id=parent_member.id,
            scope="selected",
            title="Never disclose this second conflict",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2026-12-22T15:30",
            end_local="2026-12-22T17:00",
            timezone="Europe/Berlin",
            start_utc=datetime(2026, 12, 22, 14, 30, tzinfo=UTC),
            end_utc=datetime(2026, 12, 22, 16, tzinfo=UTC),
            tags_json="[]",
            reminder_rules_json="[]",
            screen_mode="hidden",
        )
        session.add(event)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=event.id,
                household_id=event.household_id,
                member_id=member_id,
                role="required",
                response="going",
            )
        )
        session.commit()
        return event.id


def _expired_copy(token: str, *, actor_id: int) -> str:
    version, _, digest, _ = token.split(".", 3)
    issued = int((datetime.now(UTC) - timedelta(minutes=10)).timestamp())
    signed = f"{issued}:{actor_id}:{digest}".encode()
    signature = hmac.new(b"c" * 32, signed, hashlib.sha256).hexdigest()
    return f"{version}.{issued}.{digest}.{signature}"


def test_restore_issues_safe_bound_token_and_rechecks_before_durable_replay(
    calendar_env,
) -> None:
    client, factory, ids = calendar_env
    headers = _login(client, "calendar-parent@example.test")
    members = _members(client)
    parent_id = _self_member(members)["id"]
    child_id = _child_member(members, "Sam")["id"]
    candidate_payload = _event_payload(parent_id, child_id)
    candidate_payload["operation_id"] = "restore-review-candidate"
    candidate_payload["event"]["title"] = "Restore review candidate"
    created = client.post(
        "/chore-api/calendar/events", headers=headers, json=candidate_payload
    )
    assert created.status_code == 201, created.text
    candidate = created.json()["result"]["event"]
    deleted = _delete(client, headers, candidate, "restore-review-delete")

    conflict_payload = deepcopy(candidate_payload)
    conflict_payload["operation_id"] = "restore-review-first-conflict"
    conflict_payload["event"]["title"] = "Never disclose this conflict"
    conflict = client.post(
        "/chore-api/calendar/events", headers=headers, json=conflict_payload
    )
    assert conflict.status_code == 201, conflict.text

    operation_id = "restore-review-operation"
    missing = _restore(
        client,
        headers,
        deleted,
        _restore_body(deleted, operation_id=operation_id),
    )
    assert missing.status_code == 409, missing.text
    error = missing.json()["error"]
    assert set(error) == {"code", "message", "conflict_token"}
    assert error["code"] == "conflict_ack_required"
    assert error["message"] == "Review scheduling conflicts before restoring."
    assert error["conflict_token"].startswith("v1.")
    assert "Never disclose" not in missing.text

    with factory() as session:
        target = session.get(CalendarEvent, deleted["event_id"])
        assert target.deleted_at is not None
        assert target.version == deleted["version"]
        assert session.scalar(
            select(CalendarMutationReceipt).where(
                CalendarMutationReceipt.operation_id == operation_id
            )
        ) is None

    expired = _restore(
        client,
        headers,
        deleted,
        _restore_body(
            deleted,
            operation_id=operation_id,
            token=_expired_copy(error["conflict_token"], actor_id=ids["parent"]),
        ),
    )
    assert expired.status_code == 409
    assert set(expired.json()["error"]) == {"code", "message"}
    assert expired.json()["error"]["code"] == "conflict_changed"

    added_id = _add_conflicting_event(factory, ids, child_id)
    changed = _restore(
        client,
        headers,
        deleted,
        _restore_body(
            deleted,
            operation_id=operation_id,
            token=error["conflict_token"],
        ),
    )
    assert changed.status_code == 409
    assert set(changed.json()["error"]) == {"code", "message"}
    assert changed.json()["error"]["code"] == "conflict_changed"
    assert added_id not in changed.text
    assert "Never disclose" not in changed.text

    reviewed = _restore(
        client,
        headers,
        deleted,
        _restore_body(deleted, operation_id=operation_id),
    )
    fresh_token = reviewed.json()["error"]["conflict_token"]
    assert fresh_token != error["conflict_token"]
    accepted_body = _restore_body(
        deleted, operation_id=operation_id, token=fresh_token
    )
    accepted = _restore(client, headers, deleted, accepted_body)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["replayed"] is False
    restored_version = accepted.json()["result"]["event"]["version"]

    replayed = _restore(client, headers, deleted, accepted_body)
    assert replayed.status_code == 200, replayed.text
    assert replayed.json()["replayed"] is True
    assert replayed.json()["result"]["event"]["version"] == restored_version
    with factory() as session:
        durable = session.get(CalendarEvent, deleted["event_id"])
        assert durable.deleted_at is None
        assert durable.version == restored_version
        assert session.scalar(
            select(CalendarMutationReceipt).where(
                CalendarMutationReceipt.operation_id == operation_id
            )
        ) is not None


def test_incomplete_restore_review_cannot_issue_token_or_write(
    calendar_env, monkeypatch
) -> None:
    client, factory, _ = calendar_env
    headers = _login(client, "calendar-parent@example.test")
    members = _members(client)
    payload = _event_payload(
        _self_member(members)["id"], _child_member(members, "Sam")["id"]
    )
    payload["operation_id"] = "restore-incomplete-create"
    created = client.post("/chore-api/calendar/events", headers=headers, json=payload)
    deleted = _delete(
        client,
        headers,
        created.json()["result"]["event"],
        "restore-incomplete-delete",
    )

    def incomplete_fetch(*args, **kwargs):
        del args
        return SimpleNamespace(
            items=(), complete=False, checked_through=kwargs["start_utc"]
        )

    monkeypatch.setattr(
        "app.services.calendar.read.fetch_internal_occurrences", incomplete_fetch
    )
    denied = _restore(
        client,
        headers,
        deleted,
        _restore_body(deleted, operation_id="restore-incomplete"),
    )
    assert denied.status_code == 409, denied.text
    assert set(denied.json()["error"]) == {"code", "message"}
    assert denied.json()["error"]["code"] == "conflict_changed"
    with factory() as session:
        durable = session.get(CalendarEvent, deleted["event_id"])
        assert durable.deleted_at is not None
        assert durable.version == deleted["version"]


def test_child_immediate_restore_is_self_only_and_trash_remains_parent_only(
    calendar_env,
) -> None:
    client, _, _ = calendar_env
    sam_headers = _login(client, "sam@example.test")
    sam = _self_member(_members(client))["id"]
    created = client.post(
        "/chore-api/calendar/events",
        headers=sam_headers,
        json=_personal_payload(
            sam, operation_id="sam-restore-create", title="Sam private plan"
        ),
    )
    assert created.status_code == 201, created.text
    deleted = _delete(
        client,
        sam_headers,
        created.json()["result"]["event"],
        "sam-restore-delete",
    )
    trash = client.get("/chore-api/calendar/trash")
    assert trash.status_code == 403

    jo_headers = _login(client, "jo@example.test")
    denied = _restore(
        client,
        jo_headers,
        deleted,
        _restore_body(deleted, operation_id="jo-cannot-restore-sam"),
    )
    assert denied.status_code == 404
    assert "Sam private plan" not in denied.text

    sam_headers = _login(client, "sam@example.test")
    restored = _restore(
        client,
        sam_headers,
        deleted,
        _restore_body(deleted, operation_id="sam-immediate-restore"),
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["result"]["event"]["title"] == "Sam private plan"
