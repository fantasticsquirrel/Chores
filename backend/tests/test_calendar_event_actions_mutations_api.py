from __future__ import annotations

from sqlalchemy import func, select

from app.models.calendar import CalendarEvent
from app.models.homeschool import HomeschoolAttendance
from test_calendar_event_actions_api import _detail, _login, actions_env


def test_advertised_request_change_transitions_without_child_publication(
    actions_env,
) -> None:
    client, factory, event_ids = actions_env
    headers = _login(client, "actions-manager-child@example.test")
    shared = _detail(client, event_ids["shared"])
    assert "request_change" in shared["allowed_actions"]

    created = client.post(
        "/chore-api/calendar/requests",
        headers=headers,
        json={
            "operation_id": "actions-request-change",
            "kind": "change_event",
            "source_event_id": shared["id"],
            "source_event_version": shared["version"],
            "proposal": {
                "title": "Shared action plan later",
                "time": {
                    "all_day": False,
                    "start": "2027-01-12T16:00",
                    "end": "2027-01-12T17:00",
                    "timezone": "Europe/Berlin",
                },
                "requested_scope": "selected",
                "suggested_member_ids": [event_ids["student_member"]],
                "duration_minutes": 60,
                "public_description": "Please move this plan.",
                "needs_ride": False,
                "recurrence": None,
                "private_fields_present": False,
            },
        },
    )
    assert created.status_code == 201, created.text
    request = created.json()["result"]["request"]
    assert request["state"] == "pending"

    denied = client.post(
        f"/chore-api/calendar/requests/{request['id']}/decision",
        headers=headers,
        json={
            "operation_id": "child-cannot-publish",
            "expected_version": request["version"],
            "decision": "decline",
        },
    )
    assert denied.status_code == 403
    with factory() as session:
        assert session.get(CalendarEvent, shared["id"]).version == shared["version"]

    withdrawn = client.post(
        f"/chore-api/calendar/requests/{request['id']}/withdraw",
        headers=headers,
        json={
            "operation_id": "actions-withdraw-change",
            "expected_version": request["version"],
        },
    )
    assert withdrawn.status_code == 200, withdrawn.text
    assert withdrawn.json()["result"]["request"]["state"] == "withdrawn"


def test_school_link_update_and_untag_do_not_award_attendance(actions_env) -> None:
    client, factory, event_ids = actions_env
    headers = _login(client, "actions-parent@example.test")
    shared = _detail(client, event_ids["shared"])
    assert "manage_school_link" in shared["allowed_actions"]
    assert "school_link" not in shared

    tagged = client.patch(
        f"/chore-api/calendar/events/{shared['id']}",
        headers=headers,
        json={
            "operation_id": "actions-tag-school",
            "expected_version": shared["version"],
            "edit_scope": "series",
            "original_occurrence_key": None,
            "changes": {
                "school_link": {
                    "student_member_ids": [event_ids["student_member"]],
                    "subject_ids": [str(event_ids["subject"])],
                }
            },
        },
    )
    assert tagged.status_code == 200, tagged.text
    tagged_event = tagged.json()["result"]["event"]
    assert tagged_event["school_link"]["student_member_ids"] == [
        event_ids["student_member"]
    ]

    untagged = client.patch(
        f"/chore-api/calendar/events/{shared['id']}",
        headers=headers,
        json={
            "operation_id": "actions-untag-school",
            "expected_version": tagged_event["version"],
            "edit_scope": "series",
            "original_occurrence_key": None,
            "changes": {"school_link": None},
        },
    )
    assert untagged.status_code == 200, untagged.text
    assert "school_link" not in untagged.json()["result"]["event"]
    with factory() as session:
        assert session.scalar(select(func.count(HomeschoolAttendance.id))) == 0
