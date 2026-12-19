from __future__ import annotations

from test_calendar_lifecycle_api import (
    lifecycle_api,
    login,
    member_ids,
    recurring_event_payload,
)


def _create_series(client, headers: dict[str, str]) -> dict:
    owner_member_id, child_member_id, _ = member_ids(client)
    response = client.post(
        "/chore-api/calendar/events",
        headers=headers,
        json=recurring_event_payload(
            owner_member_id,
            child_member_id,
            operation_id="scoped-trash-create",
        ),
    )
    assert response.status_code == 201, response.text
    return response.json()["result"]["event"]


def _range_dates(client) -> list[str]:
    response = client.get(
        "/chore-api/calendar/range",
        params={
            "start": "2026-06-01",
            "end": "2026-06-05",
            "timezone": "America/Chicago",
        },
    )
    assert response.status_code == 200, response.text
    return [row["original_occurrence_key"] for row in response.json()["occurrences"]]


def test_occurrence_delete_is_scoped_durable_and_restorable(lifecycle_api) -> None:
    client, _, _ = lifecycle_api
    headers = login(client, "lifecycle-owner@example.test")
    event = _create_series(client, headers)

    deleted = client.request(
        "DELETE",
        f"/chore-api/calendar/events/{event['id']}",
        headers=headers,
        json={
            "operation_id": "delete-middle-occurrence",
            "expected_version": event["version"],
            "edit_scope": "occurrence",
            "original_occurrence_key": "2026-06-02T09:00",
        },
    )
    assert deleted.status_code == 200, deleted.text
    result = deleted.json()["result"]
    assert result["event_id"] != event["id"]
    assert result["edit_scope"] == "occurrence"
    assert result["original_occurrence_key"] == "2026-06-02T09:00"
    assert result["version"] >= 1
    assert _range_dates(client) == ["2026-06-01T09:00", "2026-06-03T09:00"]

    trash = client.get("/chore-api/calendar/trash", params={"limit": 20})
    assert trash.status_code == 200, trash.text
    assert [row["event_id"] for row in trash.json()["items"]] == [
        result["event_id"]
    ]
    restore = client.post(
        f"/chore-api/calendar/events/{result['event_id']}/restore",
        headers=headers,
        json={
            "operation_id": "restore-middle-occurrence",
            "expected_version": result["version"],
            "edit_scope": "occurrence",
            "original_occurrence_key": "2026-06-02T09:00",
        },
    )
    assert restore.status_code == 200, restore.text
    assert _range_dates(client) == [
        "2026-06-01T09:00",
        "2026-06-02T09:00",
        "2026-06-03T09:00",
    ]
