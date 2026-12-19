"""Occurrence-aware Attendance backreferences for authorized school links."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from app.services.calendar.layers_contracts import MAX_RANGE_DAYS


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC)


def occurrence_household_days(
    *, start_utc: datetime, end_utc: datetime, household_zone: ZoneInfo
) -> tuple[date, ...]:
    """Return household days touched by a half-open occurrence interval."""

    start_instant = _utc(start_utc)
    end_instant = _utc(end_utc)
    if end_instant <= start_instant:
        raise HTTPException(
            status_code=503, detail="Stored Calendar school link interval is invalid."
        )
    start = start_instant.astimezone(household_zone)
    end = end_instant.astimezone(household_zone)
    end_exclusive = end.date()
    if end.time() != time.min:
        end_exclusive += timedelta(days=1)
    day_count = (end_exclusive - start.date()).days
    if day_count < 1 or day_count > MAX_RANGE_DAYS:
        raise HTTPException(
            status_code=503, detail="Calendar school link range is too large."
        )
    return tuple(start.date() + timedelta(days=offset) for offset in range(day_count))


def build_school_link(
    *,
    student_member_ids: Sequence[str],
    subject_ids: Sequence[str],
    students: Sequence[Mapping[str, Any]],
    start_utc: datetime,
    end_utc: datetime,
    household_zone: ZoneInfo,
) -> dict[str, Any]:
    """Build a fresh school link without accepting persisted backreferences."""

    days = occurrence_household_days(
        start_utc=start_utc, end_utc=end_utc, household_zone=household_zone
    )
    backrefs: list[dict[str, Any]] = []
    for day in days:
        day_value = day.isoformat()
        for student in students:
            child_id = student.get("child_id")
            if (
                not isinstance(child_id, str)
                or not child_id.isdigit()
                or int(child_id) <= 0
            ):
                raise HTTPException(
                    status_code=503,
                    detail="Stored Calendar school link is invalid.",
                )
            backrefs.append(
                {
                    "child_id": child_id,
                    "date": day_value,
                    "href": "/homeschool?"
                    + urlencode({"attendance": day_value, "child": child_id}),
                    "can_view": bool(student.get("can_view")),
                    "can_edit": bool(student.get("can_edit")),
                }
            )
    return {
        "student_member_ids": list(student_member_ids),
        "subject_ids": list(subject_ids),
        "attendance_backrefs": backrefs,
    }


def school_link_for_occurrence(
    school_link: Mapping[str, Any] | None,
    *,
    start_utc: datetime,
    end_utc: datetime,
    household_zone: ZoneInfo | None,
) -> dict[str, Any] | None:
    """Copy an already-authorized link onto one effective occurrence."""

    if school_link is None or household_zone is None:
        return None
    raw_students = school_link.get("attendance_backrefs")
    member_ids = school_link.get("student_member_ids")
    subject_ids = school_link.get("subject_ids")
    if (
        not isinstance(raw_students, list)
        or not isinstance(member_ids, list)
        or not isinstance(subject_ids, list)
    ):
        raise HTTPException(
            status_code=503, detail="Stored Calendar school link is invalid."
        )
    students: list[dict[str, Any]] = []
    seen: set[str] = set()
    for value in raw_students:
        if not isinstance(value, Mapping):
            raise HTTPException(
                status_code=503, detail="Stored Calendar school link is invalid."
            )
        child_id = value.get("child_id")
        if not isinstance(child_id, str) or child_id in seen:
            continue
        seen.add(child_id)
        students.append(
            {
                "child_id": child_id,
                "can_view": value.get("can_view") is True,
                "can_edit": value.get("can_edit") is True,
            }
        )
    if not students:
        return None
    return build_school_link(
        student_member_ids=member_ids,
        subject_ids=subject_ids,
        students=students,
        start_utc=start_utc,
        end_utc=end_utc,
        household_zone=household_zone,
    )


__all__ = [
    "build_school_link",
    "occurrence_household_days",
    "school_link_for_occurrence",
]
