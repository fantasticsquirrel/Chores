"""Bridge authorized Discovery completions to household-local school days."""

from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from sqlalchemy import select, func
from sqlalchemy.orm import Session

from app.models import Child, Household, User, DiscoveryCompletion as Completion
from app.models.homeschool import HomeschoolAttendance, HomeschoolSubject
from app.models.enums import UserRole
from app.schemas.homeschool import CreateHomeschoolSubjectRequest
from app.services.homeschool.subjects import (
    create_household_subject,
    list_household_subjects,
)
from app.services.modules import ModuleService
from app.services.discovery import scoped_child


def lock_household(db: Session, hid: int):
    conn = db.connection()
    if (
        conn.dialect.name == "sqlite"
        and not conn.connection.driver_connection.in_transaction
    ):
        conn.exec_driver_sql("BEGIN IMMEDIATE")
    return db.scalar(select(Household).where(Household.id == hid).with_for_update())


def school_day(timezone):
    try:
        return datetime.now(ZoneInfo(timezone)).date()
    except (ValueError, ZoneInfoNotFoundError):
        raise HTTPException(
            409, "Check your household time zone before recording attendance."
        ) from None


def record(db, row, subject):
    row.subject_id = subject.id
    existing = db.scalar(
        select(HomeschoolAttendance).filter_by(
            household_id=row.household_id,
            child_id=row.child_id,
            subject_id=subject.id,
            date=row.date,
        )
    )
    if existing:
        row.state = "preserved"
        return
    db.add(
        HomeschoolAttendance(
            household_id=row.household_id,
            child_id=row.child_id,
            subject_id=subject.id,
            date=row.date,
            present=True,
            comment=("Discovery Lab · " + row.title)[:2000],
        )
    )
    row.state = "recorded"


def finish(db: Session, user: User, child_id: int, entry: dict, household: Household):
    date = school_day(household.timezone)
    hid = household.id
    key = dict(
        household_id=hid, child_id=child_id, exploration_id=entry["id"], date=date
    )
    existing = db.scalar(select(Completion).filter_by(**key))
    if existing:
        return existing
    row = Completion(
        **key, title=entry["title"], subject=entry["subject"].strip(), state="finished"
    )
    db.add(row)
    modules = ModuleService()
    enabled = any(
        module.key == "homeschool" and active
        for module, active in modules.list_household_access(db, hid)
    )
    # Children may only report their own authorized activity. School records remain private.
    if not enabled or (
        user.role != UserRole.CHILD
        and not modules.can_access_module(db, user, "homeschool", manage=True)
    ):
        return row
    matches = [
        s
        for s in list_household_subjects(db, hid)
        if s.active and s.name.strip().casefold() == row.subject.casefold()
    ]
    if len(matches) == 1:
        record(db, row, matches[0])
    else:
        row.state = "pending"
    return row


def pending(db, hid):
    query = (
        select(Completion, Child.name)
        .join(Child, (Child.id == Completion.child_id) & (Child.household_id == hid))
        .where(
            Completion.household_id == hid,
            Completion.state == "pending",
            Child.active.is_(True),
        )
    )
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    return {
        "total": total,
        "items": [
            {
                "id": row.id,
                "child_id": row.child_id,
                "child_name": name,
                "title": row.title,
                "subject": row.subject,
                "date": row.date,
            }
            for row, name in db.execute(query.order_by(Completion.id).limit(25))
        ],
    }


def resolve(db, user, completion_id, payload):
    hid = user.household_id
    lock_household(db, hid)
    row = db.scalar(select(Completion).filter_by(household_id=hid, id=completion_id))
    if not row:
        raise HTTPException(404, "Completion not found.")
    if row.state != "pending":
        raise HTTPException(409, "Already reviewed. Refresh to see remaining requests.")
    scoped_child(db, user, row.child_id)
    if payload.action == "dismiss":
        row.state = "dismissed"
        return row
    if payload.action == "link":
        subject = db.scalar(
            select(HomeschoolSubject).filter_by(
                id=payload.subject_id, household_id=hid, active=True
            )
        )
        if not subject:
            raise HTTPException(404, "Active subject not found.")
    else:
        if not 1 <= len(row.subject) <= 255 or any(
            s.name.strip().casefold() == row.subject.casefold()
            for s in list_household_subjects(db, hid)
        ):
            raise HTTPException(
                409, "Choose an existing subject or reactivate it first."
            )
        subject = create_household_subject(
            db,
            CreateHomeschoolSubjectRequest(
                household_id=hid, name=row.subject, color=payload.color
            ),
        )
        db.flush()
    record(db, row, subject)
    return row
