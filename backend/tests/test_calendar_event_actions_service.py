from __future__ import annotations

import pytest

from app.models.enums import UserRole
from app.services.calendar.allowed_actions import event_allowed_actions


def _actions(**overrides) -> list[str]:
    values = {
        "role": UserRole.CHILD,
        "scope": "selected",
        "status": "confirmed",
        "deleted": False,
        "can_view": True,
        "can_manage": False,
        "module_can_manage": True,
        "actor_member_id": "actor",
        "creator_member_id": "parent",
        "participant_member_ids": {"actor"},
        "school_module_can_manage": False,
        "school_eligible_member_ids": set(),
    }
    values.update(overrides)
    return event_allowed_actions(**values)


def test_manager_child_can_request_shared_change_without_direct_edit() -> None:
    assert _actions() == ["view", "rsvp", "request_change"]


def test_manager_child_can_edit_and_ask_to_share_own_personal_event() -> None:
    actions = _actions(
        scope="personal",
        can_manage=True,
        creator_member_id="actor",
    )
    assert actions == [
        "view",
        "update",
        "delete",
        "duplicate",
        "cancel",
        "export",
        "rsvp",
        "request_change",
    ]


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({"module_can_manage": False}, ["view"]),
        ({"can_view": False}, []),
        ({"status": "cancelled"}, ["view"]),
        (
            {"status": "deleted", "deleted": True, "can_manage": True},
            ["view", "restore"],
        ),
        (
            {
                "scope": "personal",
                "creator_member_id": "another-child",
            },
            ["view", "rsvp"],
        ),
    ],
)
def test_child_actions_fail_closed_for_ineligible_sources(
    overrides: dict, expected: list[str]
) -> None:
    assert _actions(**overrides) == expected


def test_parent_management_actions_match_publication_and_school_authority() -> None:
    actions = _actions(
        role=UserRole.PARENT,
        can_manage=True,
        actor_member_id="parent",
        participant_member_ids={"student"},
        school_module_can_manage=True,
        school_eligible_member_ids={"student"},
    )
    assert actions == [
        "view",
        "update",
        "delete",
        "duplicate",
        "cancel",
        "export",
        "manage_display",
        "manage_school_link",
    ]


@pytest.mark.parametrize("role", [UserRole.PARENT, UserRole.PARENT_ADMIN])
def test_parent_roles_have_identical_management_capabilities(role: UserRole) -> None:
    assert _actions(
        role=role,
        can_manage=True,
        actor_member_id="parent",
        participant_member_ids={"student"},
        school_module_can_manage=True,
        school_eligible_member_ids={"student"},
    ) == _actions(
        role=UserRole.PARENT,
        can_manage=True,
        actor_member_id="parent",
        participant_member_ids={"student"},
        school_module_can_manage=True,
        school_eligible_member_ids={"student"},
    )


@pytest.mark.parametrize(
    "overrides",
    [
        {"school_module_can_manage": False},
        {"school_eligible_member_ids": set()},
        {"participant_member_ids": {"parent"}},
        {"can_manage": False},
        {"status": "cancelled"},
    ],
)
def test_school_link_management_requires_every_authorization_fact(
    overrides: dict,
) -> None:
    values = {
        "role": UserRole.PARENT,
        "can_manage": True,
        "actor_member_id": "parent",
        "participant_member_ids": {"student"},
        "school_module_can_manage": True,
        "school_eligible_member_ids": {"student"},
    }
    values.update(overrides)
    assert "manage_school_link" not in _actions(**values)


def test_personal_scope_is_not_publishable_to_a_household_display() -> None:
    actions = _actions(
        role=UserRole.PARENT_ADMIN,
        scope="personal",
        can_manage=True,
        actor_member_id="parent",
        creator_member_id="parent",
        participant_member_ids={"student"},
        school_module_can_manage=True,
        school_eligible_member_ids={"student"},
    )
    assert "manage_display" not in actions
    assert "manage_school_link" in actions
