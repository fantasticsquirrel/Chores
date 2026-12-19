from __future__ import annotations

from datetime import datetime, timedelta
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from test_calendar_requests_api import login, requests_api


BERLIN = ZoneInfo("Europe/Berlin")
PRIVATE_FIELDS = {
    "private_notes",
    "reminder_rules",
    "directions_url",
    "meeting_url",
}
WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")


def test_one_child_series_occurrence_is_shared_without_opening_private_data(
    requests_api: TestClient,
) -> None:
    child_headers = login(requests_api, "alex-request@example.test")
    members_response = requests_api.get("/chore-api/calendar/members")
    assert members_response.status_code == 200, members_response.text
    members = members_response.json()["members"]
    alex = next(item for item in members if item["display_name"] == "Alex")
    riley = next(item for item in members if item["display_name"] == "Riley")

    first_date = datetime.now(BERLIN).date() + timedelta(days=14)
    range_start = first_date - timedelta(days=1)
    range_end = first_date + timedelta(days=29)
    created_response = requests_api.post(
        "/chore-api/calendar/events",
        headers=child_headers,
        json={
            "operation_id": "http-private-weekly-series",
            "event": {
                "title": "Private weekly swim",
                "scope": "personal",
                "time": {
                    "all_day": False,
                    "start": f"{first_date.isoformat()}T16:00",
                    "end": f"{first_date.isoformat()}T17:00",
                    "timezone": "Europe/Berlin",
                },
                "organizer_member_id": alex["id"],
                "viewer_member_ids": [],
                "participants": [{"member_id": alex["id"], "role": "required"}],
                "guests": [],
                "description": "Private series description",
                "private_notes": "Bring the private locker key",
                "place": "Private pool entrance",
                "directions_url": "https://private.example.test/route",
                "meeting_url": "https://private.example.test/call",
                "tags": ["private-series"],
                "busy_mode": "busy",
                "recurrence": {
                    "frequency": "weekly",
                    "interval": 1,
                    "weekdays": [WEEKDAYS[first_date.weekday()]],
                    "end": {"kind": "after_count", "count": 4},
                },
                "transport_legs": [],
                "resource_reservations": [],
                "reminder_rules": [
                    {
                        "kind": "offset",
                        "amount": 30,
                        "unit": "minutes",
                        "channels": ["in_app"],
                    }
                ],
                "screen_publication": {"mode": "hidden"},
                "source_links": [],
            },
        },
    )
    assert created_response.status_code == 201, created_response.text
    source = created_response.json()["result"]["event"]

    initial_range_response = requests_api.get(
        "/chore-api/calendar/range",
        params={
            "start": range_start.isoformat(),
            "end": range_end.isoformat(),
            "timezone": "Europe/Berlin",
        },
    )
    assert initial_range_response.status_code == 200, initial_range_response.text
    initial_occurrences = [
        item
        for item in initial_range_response.json()["occurrences"]
        if item["event_id"] == source["id"]
    ]
    assert len(initial_occurrences) == 4
    promoted_occurrence = initial_occurrences[1]
    occurrence_key = promoted_occurrence["original_occurrence_key"]

    parent_headers = login(requests_api, "reviewer@example.test")
    title_edit_response = requests_api.patch(
        f"/chore-api/calendar/events/{source['id']}",
        headers=parent_headers,
        json={
            "operation_id": "http-supervised-title-edit",
            "expected_version": source["version"],
            "edit_scope": "series",
            "changes": {"title": "Supervised weekly swim"},
        },
    )
    assert title_edit_response.status_code == 200, title_edit_response.text
    supervised = title_edit_response.json()["result"]["event"]
    assert supervised["title"] == "Supervised weekly swim"
    assert supervised["version"] == source["version"] + 1
    assert PRIVATE_FIELDS.isdisjoint(supervised)
    assert "Bring the private locker key" not in title_edit_response.text
    assert "private.example.test" not in title_edit_response.text

    private_edit_response = requests_api.patch(
        f"/chore-api/calendar/events/{source['id']}",
        headers=parent_headers,
        json={
            "operation_id": "http-forbidden-private-edit",
            "expected_version": supervised["version"],
            "edit_scope": "series",
            "changes": {
                "private_notes": "Parent overwrite",
                "reminder_rules": [],
                "directions_url": None,
                "meeting_url": None,
            },
        },
    )
    assert private_edit_response.status_code == 403, private_edit_response.text
    assert private_edit_response.json()["error"]["code"] == "forbidden"
    assert "Bring the private locker key" not in private_edit_response.text

    child_headers = login(requests_api, "alex-request@example.test")
    child_source_response = requests_api.get(
        f"/chore-api/calendar/events/{source['id']}"
    )
    assert child_source_response.status_code == 200, child_source_response.text
    child_source = child_source_response.json()["event"]
    assert child_source["version"] == supervised["version"]
    assert child_source["private_notes"] == "Bring the private locker key"
    assert child_source["directions_url"] == "https://private.example.test/route"
    assert child_source["meeting_url"] == "https://private.example.test/call"
    assert child_source["reminder_rules"] == [
        {
            "kind": "offset",
            "amount": 30,
            "unit": "minutes",
            "channels": ["in_app"],
        }
    ]
    moved_start = (
        datetime.fromisoformat(promoted_occurrence["display_start"]) + timedelta(hours=2)
    ).isoformat(timespec="minutes")
    moved_end = (
        datetime.fromisoformat(promoted_occurrence["display_end"]) + timedelta(hours=2)
    ).isoformat(timespec="minutes")

    request_payload = {
        "operation_id": "http-one-occurrence-share-request",
        "kind": "promote_event",
        "source_event_id": source["id"],
        "source_event_version": child_source["version"],
        "original_occurrence_key": occurrence_key,
        "recurrence_scope": "occurrence",
        "proposal": {
            "title": "Family swim",
            "time": {
                "all_day": False,
                "start": moved_start,
                "end": moved_end,
                "timezone": "Europe/Berlin",
            },
            "requested_scope": "selected",
            "suggested_member_ids": [riley["id"]],
            "duration_minutes": 60,
            "public_description": "Approved public plan",
            "needs_ride": False,
            "recurrence": None,
            "private_fields_present": True,
        },
        "requester_note": "Parents only decision context",
    }
    invalid_payload = dict(request_payload)
    invalid_payload.pop("recurrence_scope")
    invalid_payload["operation_id"] = "http-occurrence-key-without-scope"
    invalid_response = requests_api.post(
        "/chore-api/calendar/requests",
        headers=child_headers,
        json=invalid_payload,
    )
    assert invalid_response.status_code == 422, invalid_response.text

    unchanged_response = requests_api.get(
        f"/chore-api/calendar/events/{source['id']}"
    )
    assert unchanged_response.status_code == 200, unchanged_response.text
    unchanged = unchanged_response.json()["event"]
    assert unchanged["id"] == source["id"]
    assert unchanged["version"] == child_source["version"]
    assert unchanged["recurrence"] == child_source["recurrence"]
    assert unchanged["recurrence"]["frequency"] == "weekly"
    assert unchanged["private_notes"] == "Bring the private locker key"
    assert unchanged["directions_url"] == "https://private.example.test/route"
    assert unchanged["meeting_url"] == "https://private.example.test/call"
    assert unchanged["reminder_rules"] == child_source["reminder_rules"]
    unchanged_range_response = requests_api.get(
        "/chore-api/calendar/range",
        params={
            "start": range_start.isoformat(),
            "end": range_end.isoformat(),
            "timezone": "Europe/Berlin",
        },
    )
    assert unchanged_range_response.status_code == 200, unchanged_range_response.text
    unchanged_occurrences = unchanged_range_response.json()["occurrences"]
    assert len(unchanged_occurrences) == 4
    assert {item["event_id"] for item in unchanged_occurrences} == {source["id"]}
    pending_response = requests_api.get(
        "/chore-api/calendar/requests", params={"state": "pending"}
    )
    assert pending_response.status_code == 200, pending_response.text
    assert pending_response.json()["items"] == []

    request_response = requests_api.post(
        "/chore-api/calendar/requests",
        headers=child_headers,
        json=request_payload,
    )
    assert request_response.status_code == 201, request_response.text
    request = request_response.json()["result"]["request"]
    assert request["source_event_version"] == child_source["version"]
    assert request["original_occurrence_key"] == occurrence_key
    assert request["recurrence_scope"] == "occurrence"
    assert request["proposal"]["suggested_member_ids"] == [alex["id"], riley["id"]]

    parent_headers = login(requests_api, "reviewer@example.test")
    approval_response = requests_api.post(
        f"/chore-api/calendar/requests/{request['id']}/decision",
        headers=parent_headers,
        json={
            "operation_id": "http-one-occurrence-share-approval",
            "expected_version": request["version"],
            "decision": "approve",
            "source_event_expected_version": child_source["version"],
        },
    )
    assert approval_response.status_code == 200, approval_response.text
    approval = approval_response.json()["result"]
    assert approval["request"]["state"] == "approved"
    published = approval["published_event"]
    assert published["id"] != source["id"]
    assert published["recurrence"] is None
    assert PRIVATE_FIELDS.isdisjoint(published)

    login(requests_api, "alex-request@example.test")
    notifications_response = requests_api.get("/chore-api/notifications")
    assert notifications_response.status_code == 200, notifications_response.text
    notifications = notifications_response.json()["items"]
    approval_notifications = [
        item
        for item in notifications
        if item["module_key"] == "calendar"
        and item["category"] == "calendar_request"
    ]
    assert len(approval_notifications) == 1
    notification = approval_notifications[0]
    link_metadata = notification["link_metadata"]
    target = link_metadata["link"]
    assert target["kind"] == "calendar_event"
    assert target["event_id"] == published["id"]
    expected_target = {"kind": "calendar_event", "event_id": published["id"]}
    destination_params = {}
    expected_navigation_query = {"event": published["id"]}
    if "original_occurrence_key" in target:
        destination_occurrence_key = target["original_occurrence_key"]
        expected_target["original_occurrence_key"] = destination_occurrence_key
        destination_params["original_occurrence_key"] = destination_occurrence_key
        expected_navigation_query["occurrence"] = destination_occurrence_key
    assert target == expected_target
    assert link_metadata == {
        "notification_id": notification["id"],
        "module_key": "calendar",
        "link": expected_target,
    }
    assert notification["link_url"] == (
        f"/chore/calendar?{urlencode(expected_navigation_query)}"
    )
    assert source["id"] not in notification["link_url"]
    assert occurrence_key not in notification["link_url"]
    destination_response = requests_api.get(
        f"/chore-api/calendar/events/{target['event_id']}",
        params=destination_params,
    )
    assert destination_response.status_code == 200, destination_response.text
    destination = destination_response.json()["event"]
    assert destination["id"] == published["id"]
    assert destination["title"] == published["title"]
    assert destination["recurrence"] is None

    login(requests_api, "riley-request@example.test")
    shared_detail_response = requests_api.get(
        f"/chore-api/calendar/events/{published['id']}"
    )
    assert shared_detail_response.status_code == 200, shared_detail_response.text
    shared_detail = shared_detail_response.json()["event"]
    assert shared_detail["title"] == "Family swim"
    assert shared_detail["description"] == "Approved public plan"
    assert shared_detail["recurrence"] is None
    assert PRIVATE_FIELDS.isdisjoint(shared_detail)
    assert "place" not in shared_detail
    assert shared_detail["tags"] == []
    assert "private.example.test" not in shared_detail_response.text

    private_root_response = requests_api.get(
        f"/chore-api/calendar/events/{source['id']}"
    )
    assert private_root_response.status_code == 404, private_root_response.text
    hidden_request_response = requests_api.get(
        f"/chore-api/calendar/requests/{request['id']}"
    )
    assert hidden_request_response.status_code == 404, hidden_request_response.text

    sibling_range_response = requests_api.get(
        "/chore-api/calendar/range",
        params={
            "start": range_start.isoformat(),
            "end": range_end.isoformat(),
            "timezone": "Europe/Berlin",
        },
    )
    assert sibling_range_response.status_code == 200, sibling_range_response.text
    sibling_occurrences = sibling_range_response.json()["occurrences"]
    assert [item["event_id"] for item in sibling_occurrences] == [published["id"]]
    assert sibling_occurrences[0]["title"] == "Family swim"

    login(requests_api, "alex-request@example.test")
    child_range_response = requests_api.get(
        "/chore-api/calendar/range",
        params={
            "start": range_start.isoformat(),
            "end": range_end.isoformat(),
            "timezone": "Europe/Berlin",
        },
    )
    assert child_range_response.status_code == 200, child_range_response.text
    child_occurrences = child_range_response.json()["occurrences"]
    source_keys_after = {
        item["original_occurrence_key"]
        for item in child_occurrences
        if item["event_id"] == source["id"]
    }
    assert source_keys_after == {
        item["original_occurrence_key"]
        for item in initial_occurrences
        if item["original_occurrence_key"] != occurrence_key
    }
    approved_occurrences = [
        item for item in child_occurrences if item["event_id"] == published["id"]
    ]
    assert len(approved_occurrences) == 1
    assert approved_occurrences[0]["display_start"] == moved_start
    assert (
        approved_occurrences[0]["original_occurrence_key"]
        == approved_occurrences[0]["display_start"]
    )
    assert sum(
        item["display_start"] == promoted_occurrence["display_start"]
        for item in child_occurrences
    ) == 0
