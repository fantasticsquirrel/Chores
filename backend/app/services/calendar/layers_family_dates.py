"""Minimal parent-only family date projection.

Only the exact JSON scalar fields needed for labels and precise month/day facts
are selected. Notes, genealogy, places, sources, ages, and other facts are never
materialized by this projection.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any
from urllib.parse import urlencode

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, aliased

from app.models.calendar import CalendarMember
from app.models.family_tree import (
    FamilyTreeIdentityLink,
    FamilyTreePartnerEpisode,
    FamilyTreePerson,
)
from app.schemas.calendar_layers import CalendarLayerItem


def _label(row: Any, prefix: str = "") -> str:
    display = row[f"{prefix}display_name"]
    if isinstance(display, str) and display.strip():
        return display.strip()
    parts = [row[f"{prefix}first_name"], row[f"{prefix}last_name"]]
    combined = " ".join(part.strip() for part in parts if isinstance(part, str) and part.strip())
    return combined or "Family member"


def _precise_date(value: object) -> tuple[int, int] | None:
    if not isinstance(value, dict):
        return None
    raw = value.get("value")
    precision = value.get("precision")
    if not isinstance(raw, str) or precision != "day":
        return None
    try:
        parsed = date.fromisoformat(raw)
    except ValueError:
        return None
    return parsed.month, parsed.day


def _days_in_range(start: date, end: date, month: int, day: int) -> list[date]:
    values: list[date] = []
    for year in range(start.year, end.year + 1):
        try:
            value = date(year, month, day)
        except ValueError:
            continue
        if start <= value < end:
            values.append(value)
    return values


def _person_columns(model, prefix: str = ""):
    return [
        model.facts["display_name"].as_string().label(f"{prefix}display_name"),
        model.facts["first_name"].as_string().label(f"{prefix}first_name"),
        model.facts["last_name"].as_string().label(f"{prefix}last_name"),
    ]


def project_family_dates(
    session: Session,
    *,
    household_id: int,
    start: date,
    end: date,
    limit: int,
) -> tuple[list[CalendarLayerItem], bool]:
    items: list[CalendarLayerItem] = []
    identity = aliased(FamilyTreeIdentityLink)
    calendar_member = aliased(CalendarMember)
    people = list(
        session.execute(
            select(
                FamilyTreePerson.id,
                FamilyTreePerson.facts["birth_date"].label("birth_date"),
                calendar_member.id.label("member_id"),
                *_person_columns(FamilyTreePerson),
            )
            .outerjoin(
                identity,
                and_(
                    identity.person_id == FamilyTreePerson.id,
                    identity.household_id == household_id,
                ),
            )
            .outerjoin(
                calendar_member,
                and_(
                    calendar_member.household_id == household_id,
                    or_(
                        and_(
                            identity.child_id.is_not(None),
                            calendar_member.child_id == identity.child_id,
                        ),
                        and_(
                            identity.user_id.is_not(None),
                            calendar_member.user_id == identity.user_id,
                        ),
                    ),
                ),
            )
            .where(
                FamilyTreePerson.household_id == household_id,
                FamilyTreePerson.archived_at.is_(None),
                FamilyTreePerson.merged_into_person_id.is_(None),
            )
            .order_by(FamilyTreePerson.id)
            .limit(limit + 1)
        )
        .mappings()
    )
    for row in people[: limit + 1]:
        precise = _precise_date(row["birth_date"])
        if precise is None:
            continue
        for day in _days_in_range(start, end, *precise):
            items.append(
                CalendarLayerItem(
                    id=f"birthday:{row['id']}:{day.isoformat()}",
                    layer="birthdays",
                    date=day,
                    end_date_exclusive=day + timedelta(days=1),
                    title=f"{_label(row)} birthday"[:255],
                    member_ids=[row["member_id"]] if row["member_id"] else [],
                    status="birthday",
                    href="/family-tree?" + urlencode({"person_id": row["id"]}),
                )
            )

    first = aliased(FamilyTreePerson)
    second = aliased(FamilyTreePerson)
    first_identity = aliased(FamilyTreeIdentityLink)
    second_identity = aliased(FamilyTreeIdentityLink)
    first_member = aliased(CalendarMember)
    second_member = aliased(CalendarMember)
    partners = list(
        session.execute(
            select(
                FamilyTreePartnerEpisode.id,
                FamilyTreePartnerEpisode.person_a_id,
                FamilyTreePartnerEpisode.person_b_id,
                FamilyTreePartnerEpisode.facts["start_date"].label("start_date"),
                FamilyTreePartnerEpisode.facts["status"].as_string().label("status"),
                first_member.id.label("first_member_id"),
                second_member.id.label("second_member_id"),
                *_person_columns(first, "first_"),
                *_person_columns(second, "second_"),
            )
            .join(
                first,
                (first.id == FamilyTreePartnerEpisode.person_a_id)
                & (first.household_id == household_id)
                & first.archived_at.is_(None)
                & first.merged_into_person_id.is_(None),
            )
            .join(
                second,
                (second.id == FamilyTreePartnerEpisode.person_b_id)
                & (second.household_id == household_id)
                & second.archived_at.is_(None)
                & second.merged_into_person_id.is_(None),
            )
            .outerjoin(
                first_identity,
                and_(
                    first_identity.person_id == first.id,
                    first_identity.household_id == household_id,
                ),
            )
            .outerjoin(
                second_identity,
                and_(
                    second_identity.person_id == second.id,
                    second_identity.household_id == household_id,
                ),
            )
            .outerjoin(
                first_member,
                and_(
                    first_member.household_id == household_id,
                    or_(
                        and_(
                            first_identity.child_id.is_not(None),
                            first_member.child_id == first_identity.child_id,
                        ),
                        and_(
                            first_identity.user_id.is_not(None),
                            first_member.user_id == first_identity.user_id,
                        ),
                    ),
                ),
            )
            .outerjoin(
                second_member,
                and_(
                    second_member.household_id == household_id,
                    or_(
                        and_(
                            second_identity.child_id.is_not(None),
                            second_member.child_id == second_identity.child_id,
                        ),
                        and_(
                            second_identity.user_id.is_not(None),
                            second_member.user_id == second_identity.user_id,
                        ),
                    ),
                ),
            )
            .where(FamilyTreePartnerEpisode.household_id == household_id)
            .order_by(FamilyTreePartnerEpisode.id)
            .limit(limit + 1)
        )
        .mappings()
    )
    for row in partners[: limit + 1]:
        if row["status"] in {"ended", "separated"}:
            continue
        precise = _precise_date(row["start_date"])
        if precise is None:
            continue
        for day in _days_in_range(start, end, *precise):
            items.append(
                CalendarLayerItem(
                    id=f"anniversary:{row['id']}:{day.isoformat()}",
                    layer="birthdays",
                    date=day,
                    end_date_exclusive=day + timedelta(days=1),
                    title=(
                        f"{_label(row, 'first_')} & {_label(row, 'second_')} anniversary"
                    )[:255],
                    member_ids=[
                        member_id
                        for member_id in (row["first_member_id"], row["second_member_id"])
                        if member_id is not None
                    ],
                    status="anniversary",
                    href="/family-tree?" + urlencode({"relationship_id": row["id"]}),
                )
            )

    items.sort(key=lambda item: (item.date, item.title.casefold(), item.id))
    complete = len(people) <= limit and len(partners) <= limit and len(items) <= limit
    return items[:limit], complete


__all__ = ["project_family_dates"]
