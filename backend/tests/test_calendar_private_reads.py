from __future__ import annotations

import logging

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.models.calendar import CalendarEvent
from app.schemas.calendar_private_reads import (
    CalendarRangePrivateReadRequest,
    CalendarSearchPrivateReadRequest,
)
from app.security.calendar_limits import MAX_CALENDAR_JSON_BODY
from test_calendar_core_api import (
    _child_member,
    _event_payload,
    _login,
    _members,
    _self_member,
    calendar_env,
)


CALENDAR_ROOT = "/chore-api/calendar"


@pytest.mark.parametrize(
    ("request_type", "required_fields"),
    [
        (
            CalendarRangePrivateReadRequest,
            {
                "start": "2026-12-01",
                "end": "2027-01-01",
                "timezone": "Europe/Berlin",
            },
        ),
        (
            CalendarSearchPrivateReadRequest,
            {"q": "Library", "timezone": "Europe/Berlin"},
        ),
    ],
)
def test_private_read_schemas_treat_empty_filter_arrays_as_omitted(
    request_type, required_fields
) -> None:
    request = request_type.model_validate(
        {
            **required_fields,
            "member_id": [],
            "resource_id": [],
            "layer": [],
            "scope": [],
            "tag": [],
            "status": [],
            "busy_mode": [],
        }
    )

    assert request.member_id is None
    assert request.resource_id is None
    assert request.layer is None
    assert request.scope is None
    assert request.tag is None
    assert request.status is None
    assert request.busy_mode is None


@pytest.mark.parametrize(
    ("request_type", "required_fields"),
    [
        (
            CalendarRangePrivateReadRequest,
            {
                "start": "2026-12-01",
                "end": "2027-01-01",
                "timezone": "Europe/Berlin",
            },
        ),
        (
            CalendarSearchPrivateReadRequest,
            {"q": "Library", "timezone": "Europe/Berlin"},
        ),
    ],
)
def test_private_read_schemas_preserve_nonempty_filters_and_reject_bad_values(
    request_type, required_fields
) -> None:
    request = request_type.model_validate(
        {
            **required_fields,
            "member_id": ["unknown-or-removed-member"],
            "layer": ["chores"],
        }
    )

    assert request.member_id == ["unknown-or-removed-member"]
    assert request.layer == ["chores"]

    with pytest.raises(ValidationError):
        request_type.model_validate(
            {**required_fields, "layer": ["chores", "not-a-layer"]}
        )


def _create_private_event(
    client: TestClient, *, suffix: str = "one", start: str = "15:30"
) -> str:
    headers = _login(client, "calendar-parent@example.test")
    members = _members(client)
    payload = _event_payload(
        _self_member(members)["id"], _child_member(members, "Sam")["id"]
    )
    end_hour, end_minute = start.split(":")
    payload["operation_id"] = f"create-library-club-{suffix}"
    payload["event"]["title"] = f"Library club {suffix}"
    payload["event"]["time"]["start"] = f"2026-12-22T{start}"
    payload["event"]["time"]["end"] = (
        f"2026-12-22T{int(end_hour) + 1:02d}:{end_minute}"
    )
    payload["event"]["place"] = "Public Library"
    response = client.post(
        f"{CALENDAR_ROOT}/events", json=payload, headers=headers
    )
    assert response.status_code == 201, response.text
    return response.json()["result"]["event"]["id"]


def test_private_post_reads_match_compatible_gets_and_keep_redaction(
    calendar_env,
) -> None:
    client, _, _ = calendar_env
    event_id = _create_private_event(client)
    second_event_id = _create_private_event(client, suffix="two", start="18:30")
    child_headers = _login(client, "sam@example.test")
    range_data = {
        "start": "2026-12-01",
        "end": "2027-01-01",
        "timezone": "Europe/Berlin",
        "member_id": [],
        "resource_id": [],
        "layer": [],
        "scope": [],
        "tag": ["school"],
        "status": [],
        "busy_mode": [],
        "location_query": "Library",
        "limit": 1,
    }
    get_range = client.get(
        f"{CALENDAR_ROOT}/range",
        params={key: value for key, value in range_data.items() if value != []},
    )
    post_range = client.post(
        f"{CALENDAR_ROOT}/range", json=range_data, headers=child_headers
    )
    assert get_range.status_code == post_range.status_code == 200
    assert post_range.json() == get_range.json()
    assert post_range.json()["occurrences"][0]["event_id"] == event_id
    assert post_range.json()["next_cursor"] is not None
    assert "private_notes" not in post_range.text
    range_data["cursor"] = post_range.json()["next_cursor"]
    get_range_next = client.get(
        f"{CALENDAR_ROOT}/range",
        params={key: value for key, value in range_data.items() if value != []},
    )
    post_range_next = client.post(
        f"{CALENDAR_ROOT}/range", json=range_data, headers=child_headers
    )
    assert get_range_next.status_code == post_range_next.status_code == 200
    assert post_range_next.json() == get_range_next.json()
    assert post_range_next.json()["occurrences"][0]["event_id"] == second_event_id

    chores_only = client.post(
        f"{CALENDAR_ROOT}/range",
        json={**range_data, "layer": ["chores"], "cursor": None, "limit": 500},
        headers=child_headers,
    )
    malformed_layer = client.post(
        f"{CALENDAR_ROOT}/range",
        json={**range_data, "layer": ["chores", "not-a-layer"]},
        headers=child_headers,
    )
    assert chores_only.status_code == 200
    assert event_id not in {
        occurrence.get("event_id")
        for occurrence in chores_only.json()["occurrences"]
    }
    assert second_event_id not in {
        occurrence.get("event_id")
        for occurrence in chores_only.json()["occurrences"]
    }
    assert malformed_layer.status_code == 422

    search_data = {
        "q": "Library",
        "start": "2026-12-01",
        "end": "2027-01-01",
        "timezone": "Europe/Berlin",
        "member_id": [],
        "resource_id": [],
        "layer": [],
        "scope": [],
        "tag": ["school"],
        "status": [],
        "busy_mode": [],
        "limit": 1,
    }
    get_search = client.get(
        f"{CALENDAR_ROOT}/search",
        params={key: value for key, value in search_data.items() if value != []},
    )
    post_search = client.post(
        f"{CALENDAR_ROOT}/search", json=search_data, headers=child_headers
    )
    assert get_search.status_code == post_search.status_code == 200
    assert post_search.json() == get_search.json()
    assert [item["event_id"] for item in post_search.json()["items"]] == [event_id]
    assert post_search.json()["next_cursor"] is not None
    assert "private_notes" not in post_search.text
    search_data["cursor"] = post_search.json()["next_cursor"]
    get_search_next = client.get(
        f"{CALENDAR_ROOT}/search",
        params={key: value for key, value in search_data.items() if value != []},
    )
    post_search_next = client.post(
        f"{CALENDAR_ROOT}/search", json=search_data, headers=child_headers
    )
    assert get_search_next.status_code == post_search_next.status_code == 200
    assert post_search_next.json() == get_search_next.json()
    assert [item["event_id"] for item in post_search_next.json()["items"]] == [
        second_event_id
    ]


def test_private_post_reads_preserve_sibling_denial_and_do_not_write(
    calendar_env,
) -> None:
    client, factory, _ = calendar_env
    event_id = _create_private_event(client)
    with factory() as session:
        event = session.get(CalendarEvent, event_id)
        assert event is not None
        before = (event.version, event.updated_at)

    sibling_headers = _login(client, "jo@example.test")
    search = client.post(
        f"{CALENDAR_ROOT}/search",
        json={"q": "Library", "timezone": "Europe/Berlin", "layer": []},
        headers=sibling_headers,
    )
    calendar_range = client.post(
        f"{CALENDAR_ROOT}/range",
        json={
            "start": "2026-12-01",
            "end": "2027-01-01",
            "timezone": "Europe/Berlin",
            "tag": ["school"],
            "layer": [],
        },
        headers=sibling_headers,
    )
    assert search.status_code == calendar_range.status_code == 200
    assert search.json() == {"items": [], "next_cursor": None}
    assert calendar_range.json()["occurrences"] == []

    with factory() as session:
        event = session.get(CalendarEvent, event_id)
        assert event is not None
        assert (event.version, event.updated_at) == before


def test_private_post_reads_require_csrf_but_compatible_gets_do_not(
    calendar_env,
) -> None:
    client, _, _ = calendar_env
    _create_private_event(client)
    denied = client.post(
        f"{CALENDAR_ROOT}/search",
        json={"q": "Library", "timezone": "Europe/Berlin"},
    )
    compatible = client.get(
        f"{CALENDAR_ROOT}/search",
        params={"q": "Library", "timezone": "Europe/Berlin"},
    )
    assert denied.status_code == 403
    assert denied.json() == {"detail": "CSRF token missing or invalid."}
    assert compatible.status_code == 200


def test_private_post_validation_body_limit_and_logs_do_not_echo_text(
    calendar_env, caplog: pytest.LogCaptureFixture
) -> None:
    client, _, _ = calendar_env
    headers = _login(client, "calendar-parent@example.test")
    private_value = "family-secret-location-" * 12
    caplog.set_level(logging.INFO, logger="app.error_handling")
    invalid = client.post(
        f"{CALENDAR_ROOT}/range",
        json={
            "start": "2026-12-01",
            "end": "2027-01-01",
            "timezone": "Europe/Berlin",
            "location_query": private_value,
        },
        headers=headers,
    )
    oversized = client.post(
        f"{CALENDAR_ROOT}/search",
        content=b'\x7b"q":"private-body-sentinel"\x7d',
        headers={
            **headers,
            "Content-Type": "application/json",
            "Content-Length": str(MAX_CALENDAR_JSON_BODY + 1),
        },
    )
    assert invalid.status_code == 422
    assert invalid.json()["error"]["message"] == "Invalid calendar request."
    assert private_value not in invalid.text
    assert oversized.status_code == 413
    assert oversized.json()["error"]["code"] == "file_too_large"
    assert private_value not in caplog.text
    assert "private-body-sentinel" not in caplog.text
