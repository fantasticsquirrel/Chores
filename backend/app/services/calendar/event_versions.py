from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.calendar import CalendarEvent
from app.services.calendar.access import fail


def claim_event_version(
    session: Session,
    *,
    event: CalendarEvent,
    expected_version: int,
    action: str,
) -> datetime:
    """Atomically claim one event revision on SQLite and refresh the identity map."""

    changed_at = datetime.now(UTC)
    result = session.execute(
        update(CalendarEvent)
        .where(
            CalendarEvent.id == event.id,
            CalendarEvent.household_id == event.household_id,
            CalendarEvent.version == expected_version,
        )
        .values(version=expected_version + 1, updated_at=changed_at)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        session.expire(event)
        current_version = session.scalar(
            select(CalendarEvent.version).where(
                CalendarEvent.id == event.id,
                CalendarEvent.household_id == event.household_id,
            )
        )
        fail(
            "stale_version",
            f"Event changed; reload before {action}.",
            409,
            current_version=current_version,
        )
    session.expire(event, ["version", "updated_at"])
    session.refresh(event, attribute_names=["version", "updated_at"])
    return changed_at


__all__ = ["claim_event_version"]
