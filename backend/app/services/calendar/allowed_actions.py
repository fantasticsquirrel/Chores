"""Pure authorization projection for serialized Calendar event actions."""

from __future__ import annotations

from typing import AbstractSet

from app.models.enums import UserRole


PARENT_ROLES = {UserRole.PARENT, UserRole.PARENT_ADMIN}
ACTIVE_STATUSES = {"confirmed", "tentative"}


def event_allowed_actions(
    *,
    role: UserRole,
    scope: str,
    status: str,
    deleted: bool,
    can_view: bool,
    can_manage: bool,
    module_can_manage: bool,
    actor_member_id: str,
    creator_member_id: str,
    participant_member_ids: AbstractSet[str],
    school_module_can_manage: bool = False,
    school_eligible_member_ids: AbstractSet[str] = frozenset(),
) -> list[str]:
    """Return capabilities already authorized by server-side write policies.

    All inputs are request-local authorization facts. Keeping this helper pure
    lets detail and batched range/search reads share one action contract without
    issuing SQL while each occurrence is packed.
    """

    if not can_view:
        return []

    actions = ["view"]
    active = not deleted and status in ACTIVE_STATUSES
    if can_manage and not deleted:
        actions.extend(("update", "delete", "duplicate", "cancel", "export"))
    if can_manage and deleted:
        actions.append("restore")
    if (
        active
        and module_can_manage
        and actor_member_id in participant_member_ids
    ):
        actions.append("rsvp")

    child_proposal_source = scope in {"family", "selected"} or (
        scope == "personal" and actor_member_id == creator_member_id
    )
    if (
        active
        and role == UserRole.CHILD
        and module_can_manage
        and child_proposal_source
    ):
        actions.append("request_change")

    if active and can_manage and role in PARENT_ROLES:
        if scope in {"family", "selected"}:
            actions.append("manage_display")
        if school_module_can_manage and participant_member_ids.intersection(
            school_eligible_member_ids
        ):
            actions.append("manage_school_link")

    return actions


__all__ = ["event_allowed_actions"]
