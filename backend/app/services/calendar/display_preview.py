from __future__ import annotations

from datetime import datetime

from sqlalchemy.orm import Session

from app.models.calendar_display import CalendarDisplayPairing
from app.models.identity import Household, User
from app.schemas.calendar_display import DisplayFeed, DisplayPolicy
from app.services.calendar.access import fail
from app.services.calendar.display_feed import (
    build_safe_feed,
    load_chore_counts,
    load_safe_occurrences,
)
from app.services.calendar.display_http import default_display_policy
from app.services.calendar.display_management import validate_policy_members
from app.services.calendar.display_pairing import policy_hash
from app.services.calendar.display_security import utc


def build_pairing_preview(
    session: Session,
    *,
    pairing: CalendarDisplayPairing,
    actor: User,
    requested_policy: DisplayPolicy | None,
    now: datetime,
) -> DisplayFeed:
    if pairing.household_id is not None and pairing.household_id != actor.household_id:
        fail("not_found", "Pairing code not found.", 404)
    pairing.household_id = actor.household_id
    household = session.get(Household, actor.household_id)
    if household is None:
        fail("not_found", "Household not found.", 404)
    policy = requested_policy or default_display_policy(household.timezone)
    if requested_policy is not None:
        validate_policy_members(
            session,
            household_id=actor.household_id,
            policy=policy,
            actor=actor,
        )
    occurrences = (
        load_safe_occurrences(
            session,
            household_id=actor.household_id,
            policy=policy,
            household_timezone=household.timezone,
            now=now,
        )
        if "events" in policy.layers
        else []
    )
    chore_counts = (
        load_chore_counts(
            session,
            household_id=actor.household_id,
            policy=policy,
            household_timezone=household.timezone,
            now=now,
        )
        if "chore_counts" in policy.layers
        else []
    )
    preview = build_safe_feed(
        item_salt=pairing.challenge_hash,
        household_timezone=household.timezone,
        policy=policy,
        policy_version=1,
        credential_expires_at=utc(pairing.expires_at),
        occurrences=occurrences,
        chore_counts=chore_counts,
        now=now,
        include_management_policy=True,
    )
    pairing.preview_policy_hash = policy_hash(policy)
    return preview
