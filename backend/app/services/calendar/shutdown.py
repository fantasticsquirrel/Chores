"""Atomic Calendar shutdown wiring for alerts and paired displays."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import update
from sqlalchemy.orm import Session

from app.models.calendar_display import CalendarDisplay, CalendarDisplayPairing
from app.models.identity import User


def shutdown_calendar(
    session: Session,
    *,
    household_id: int | None,
    user_id: int | None = None,
    displays_only: bool = False,
) -> None:
    """Revoke the selected Calendar delivery surfaces in the caller's transaction."""
    if user_id is not None and household_id is None:
        raise ValueError("A user-scoped Calendar shutdown requires a household.")
    if user_id is not None:
        user = session.get(User, user_id, populate_existing=True)
        if user is None or user.household_id != household_id:
            raise ValueError("Calendar shutdown user does not belong to the household.")

    now = datetime.now(UTC)
    display_scope = [CalendarDisplay.status == "active"]
    pairing_scope = [CalendarDisplayPairing.status == "approved"]
    if household_id is not None:
        display_scope.append(CalendarDisplay.household_id == household_id)
        pairing_scope.append(CalendarDisplayPairing.household_id == household_id)
    if user_id is not None:
        display_scope.append(CalendarDisplay.approved_by_user_id == user_id)
        pairing_scope.append(CalendarDisplayPairing.approved_by_user_id == user_id)

    session.execute(
        update(CalendarDisplay)
        .where(*display_scope)
        .values(
            status="revoked",
            revoked_at=now,
            credential_hash=None,
            previous_credential_hash=None,
            previous_credential_expires_at=None,
            credential_expires_at=None,
            version=CalendarDisplay.version + 1,
            updated_at=now,
        )
        .execution_options(synchronize_session="fetch")
    )
    session.execute(
        update(CalendarDisplayPairing)
        .where(*pairing_scope)
        .values(
            status="expired",
            expires_at=now,
            exchange_token_hash=None,
            exchange_expires_at=None,
        )
        .execution_options(synchronize_session="fetch")
    )

    if not displays_only:
        # This is an independently owned contract. Import directly and let any
        # failure abort the same transaction; shutdown must never be partial.
        from app.services.calendar.alert_shutdown import (
            suppress_calendar_for_shutdown,
        )

        suppress_calendar_for_shutdown(
            session,
            household_id=household_id,
            user_id=user_id,
            reason="module_access_removed" if user_id is not None else "module_disabled",
        )
