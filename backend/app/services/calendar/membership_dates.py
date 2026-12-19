"""Household-local day conversion for Calendar membership boundaries."""

from __future__ import annotations

from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.identity import Household


def membership_zone(value: str | None) -> ZoneInfo | None:
    if not value:
        return None
    try:
        return ZoneInfo(value)
    except (ValueError, ZoneInfoNotFoundError):
        return None


def membership_day(value: datetime, zone: ZoneInfo) -> date:
    """Convert an instant to a household day; persisted naive values are UTC."""

    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.astimezone(zone).date()


def load_household_membership_zone(
    session: Session, *, household_id: int
) -> ZoneInfo | None:
    cache = session.info.setdefault("calendar_membership_zones", {})
    if household_id in cache:
        return cache[household_id]
    timezone = session.scalar(
        select(Household.timezone).where(Household.id == household_id)
    )
    zone = membership_zone(timezone)
    cache[household_id] = zone
    return zone


__all__ = [
    "load_household_membership_zone",
    "membership_day",
    "membership_zone",
]
