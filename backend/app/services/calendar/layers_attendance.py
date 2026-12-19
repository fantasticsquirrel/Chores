"""Read-only Homeschool attendance projections for Calendar."""

from __future__ import annotations

from collections.abc import Callable, Collection
from datetime import date, timedelta
from urllib.parse import urlencode

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.homeschool import HomeschoolAttendance, HomeschoolSubject
from app.models.identity import Child
from app.schemas.calendar_layers import CalendarLayerItem


def project_attendance(
    session: Session,
    *,
    household_id: int,
    start: date,
    end: date,
    child_ids: Collection[int],
    format_child_member_id: Callable[[int], str],
) -> tuple[list[CalendarLayerItem], bool]:
    """Return bounded summaries without loading comments, grades, or day notes."""

    scope = sorted(set(child_ids))
    if not scope:
        return [], True

    rows = list(
        session.execute(
            select(
                HomeschoolAttendance.id,
                HomeschoolAttendance.child_id,
                HomeschoolAttendance.subject_id,
                HomeschoolAttendance.date,
                HomeschoolAttendance.present,
                HomeschoolSubject.name,
            )
            .join(
                HomeschoolSubject,
                (HomeschoolSubject.id == HomeschoolAttendance.subject_id)
                & (HomeschoolSubject.household_id == household_id),
            )
            .join(
                Child,
                (Child.id == HomeschoolAttendance.child_id)
                & (Child.household_id == household_id)
                & Child.active.is_(True),
            )
            .where(
                HomeschoolAttendance.household_id == household_id,
                HomeschoolAttendance.child_id.in_(scope),
                HomeschoolAttendance.date >= start,
                HomeschoolAttendance.date < end,
            )
            .order_by(
                HomeschoolAttendance.date,
                HomeschoolAttendance.child_id,
                HomeschoolSubject.name,
                HomeschoolAttendance.id,
            )
        )
    )
    items: list[CalendarLayerItem] = []
    for attendance_id, child_id, _subject_id, day, present, subject_name in rows:
        member_id = format_child_member_id(child_id)
        href = "/homeschool?" + urlencode(
            {"attendance": day.isoformat(), "child": child_id}
        )
        items.append(
            CalendarLayerItem(
                id=f"attendance:{attendance_id}",
                layer="attendance",
                date=day,
                end_date_exclusive=day + timedelta(days=1),
                title=subject_name,
                member_ids=[member_id],
                status="present" if present else "absent",
                href=href,
            )
        )
    return items, True


__all__ = ["project_attendance"]
