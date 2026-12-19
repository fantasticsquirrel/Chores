from __future__ import annotations

import json
import secrets
import sys
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from sqlalchemy import func, select  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.db import get_session_factory, initialize_database  # noqa: E402
from app.models.calendar import (  # noqa: E402
    CalendarEvent,
    CalendarEventGrant,
    CalendarEventParticipant,
)
from app.models.homeschool import HomeschoolAttendance, HomeschoolSubject  # noqa: E402
from app.models.identity import Child, Household, User  # noqa: E402
from app.models.modules import HouseholdModuleAccess, Module, UserModuleAccess  # noqa: E402
from app.models.enums import UserRole  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.services.calendar.access import sync_household_members  # noqa: E402
from app.services.modules import ModuleService  # noqa: E402
from scripts.smoke_safety import require_isolated_smoke_database  # noqa: E402


@dataclass(frozen=True)
class Login:
    email: str
    password: str


@dataclass(frozen=True)
class CalendarSmokeFixture:
    household_id: int
    other_household_id: int
    parent_admin: Login
    second_parent: Login
    sam: Login
    jo: Login
    viewer: Login
    other_household_account: Login
    sam_member_id: str
    jo_member_id: str
    no_login_student_member_id: str
    parent_admin_member_id: str
    second_parent_member_id: str
    viewer_member_id: str
    viewer_user_id: int
    sam_child_id: int
    other_member_id: str
    other_event_id: str
    jo_conflict_event_id: str
    homeschool_subject_id: str
    historical_attendance_id: int
    historical_attendance_date: str
    historical_attendance_comment: str
    display_safe_label: str
    display_safe_labels: list[str]
    display_private_titles: list[str]
    display_source_event_ids: list[str]
    event_date: str
    event_start: str
    event_end: str
    conflict_start: str
    conflict_end: str
    event_title: str
    share_title: str
    timezone: str


def _next_id(session, model: type[Household] | type[User] | type[Child]) -> int:
    return (session.scalar(select(func.coalesce(func.max(model.id), 0))) or 0) + 1


def _user(
    *,
    user_id: int,
    household_id: int,
    email: str,
    password: str,
    role: UserRole,
    child_id: int | None = None,
) -> User:
    return User(
        id=user_id,
        household_id=household_id,
        email=email,
        password_hash=hash_password(password),
        role=role,
        child_id=child_id,
        active=True,
    )


def _calendar_grant(
    session,
    *,
    user: User,
    can_manage: bool,
) -> None:
    session.add(
        UserModuleAccess(
            user_id=user.id,
            module_key="calendar",
            can_view=True,
            can_manage=can_manage,
        )
    )


def _local_to_utc(value: str, timezone: str) -> datetime:
    return datetime.fromisoformat(value).replace(tzinfo=ZoneInfo(timezone)).astimezone(UTC)


def _event(
    *,
    household_id: int,
    creator_id: str,
    title: str,
    start: str,
    end: str,
    timezone: str,
    scope: str = "selected",
    all_day: bool = False,
) -> CalendarEvent:
    return CalendarEvent(
        household_id=household_id,
        created_by_member_id=creator_id,
        organizer_member_id=creator_id,
        scope=scope,
        title=title,
        tags_json="[]",
        status="confirmed",
        busy_mode="busy",
        all_day=all_day,
        start_local=start,
        end_local=end,
        timezone=timezone,
        start_utc=_local_to_utc(start, timezone),
        end_utc=_local_to_utc(end, timezone),
        screen_mode="hidden",
    )


def main() -> None:
    settings = get_settings()
    require_isolated_smoke_database(settings.database_url)
    initialize_database(settings)
    session_factory = get_session_factory(settings.database_url)

    suffix = secrets.token_hex(5)
    password = f"calendar-smoke-{secrets.token_urlsafe(15)}"
    timezone = "Europe/Berlin"
    event_day = datetime.now(ZoneInfo(timezone)).date() + timedelta(days=14)
    event_date = event_day.isoformat()
    event_start = f"{event_date}T15:30"
    event_end = f"{event_date}T17:00"
    conflict_start = f"{event_date}T15:30"
    conflict_end = f"{event_date}T16:00"
    event_title = "Library club"
    share_title = "Sam share request"
    historical_attendance_day = event_day - timedelta(days=7)
    historical_attendance_date = historical_attendance_day.isoformat()
    historical_attendance_comment = "Earlier literature notes"
    display_day = datetime.now(ZoneInfo(timezone)).date()
    display_date = display_day.isoformat()
    display_safe_label = "Family reading"
    display_specs = [
        (
            "Reading plan details",
            display_safe_label,
            display_date,
            (display_day + timedelta(days=1)).isoformat(),
            True,
        ),
        (
            "Pickup route details",
            "Library pickup",
            f"{(display_day + timedelta(days=1)).isoformat()}T16:00",
            f"{(display_day + timedelta(days=1)).isoformat()}T16:30",
            False,
        ),
        (
            "Pool booking details",
            "Swim practice",
            f"{(display_day + timedelta(days=2)).isoformat()}T17:00",
            f"{(display_day + timedelta(days=2)).isoformat()}T18:00",
            False,
        ),
        (
            "Meal planning details",
            "Dinner together",
            f"{(display_day + timedelta(days=4)).isoformat()}T18:30",
            f"{(display_day + timedelta(days=4)).isoformat()}T19:30",
            False,
        ),
    ]

    with session_factory() as session:
        household_id = _next_id(session, Household)
        other_household_id = household_id + 1
        first_user_id = _next_id(session, User)
        first_child_id = _next_id(session, Child)

        main_household = Household(
            id=household_id,
            name=f"Calendar QA Household {suffix}",
            timezone=timezone,
            owner_user_id=first_user_id,
        )
        other_household = Household(
            id=other_household_id,
            name=f"Unrelated Calendar QA Household {suffix}",
            timezone=timezone,
            owner_user_id=first_user_id + 5,
        )
        session.add_all([main_household, other_household])

        sam_child = Child(
            id=first_child_id,
            household_id=household_id,
            name="Sam",
            active=True,
        )
        jo_child = Child(
            id=first_child_id + 1,
            household_id=household_id,
            name="Jo",
            active=True,
        )
        no_login_child = Child(
            id=first_child_id + 2,
            household_id=household_id,
            name="Riley (no login)",
            active=True,
        )

        emails = {
            "admin": f"calendar.admin.{suffix}@example.test",
            "second": f"calendar.parent.{suffix}@example.test",
            "sam": f"calendar.sam.{suffix}@example.test",
            "jo": f"calendar.jo.{suffix}@example.test",
            "viewer": f"calendar.viewer.{suffix}@example.test",
            "other": f"calendar.other.{suffix}@example.test",
        }
        parent_admin = _user(
            user_id=first_user_id,
            household_id=household_id,
            email=emails["admin"],
            password=password,
            role=UserRole.PARENT_ADMIN,
        )
        second_parent = _user(
            user_id=first_user_id + 1,
            household_id=household_id,
            email=emails["second"],
            password=password,
            role=UserRole.PARENT,
        )
        sam_user = _user(
            user_id=first_user_id + 2,
            household_id=household_id,
            email=emails["sam"],
            password=password,
            role=UserRole.CHILD,
            child_id=sam_child.id,
        )
        jo_user = _user(
            user_id=first_user_id + 3,
            household_id=household_id,
            email=emails["jo"],
            password=password,
            role=UserRole.CHILD,
            child_id=jo_child.id,
        )
        viewer = _user(
            user_id=first_user_id + 4,
            household_id=household_id,
            email=emails["viewer"],
            password=password,
            role=UserRole.PARENT,
        )
        other_user = _user(
            user_id=first_user_id + 5,
            household_id=other_household_id,
            email=emails["other"],
            password=password,
            role=UserRole.PARENT_ADMIN,
        )
        # Household ownership and user membership are a deliberately deferred
        # cycle, while Child.household_id is immediate. Establish both owner
        # pairs first so SQLAlchemy cannot flush the pending children ahead of
        # their households on an empty smoke database.
        session.add_all([parent_admin, other_user])
        session.flush()
        session.add_all([sam_child, jo_child, no_login_child])
        session.flush()
        session.add_all([second_parent, sam_user, jo_user, viewer])
        session.flush()

        ModuleService().ensure_catalog(session)
        calendar_module = session.get(Module, "calendar")
        if calendar_module is None:
            raise RuntimeError("Calendar must exist in the checked module catalog.")
        calendar_module.enabled = True
        session.add_all(
            [
                HouseholdModuleAccess(
                    household_id=household_id,
                    module_key="calendar",
                    enabled=True,
                ),
                HouseholdModuleAccess(
                    household_id=other_household_id,
                    module_key="calendar",
                    enabled=True,
                ),
                HouseholdModuleAccess(
                    household_id=household_id,
                    module_key="homeschool",
                    enabled=True,
                ),
            ]
        )
        for user in (parent_admin, second_parent, sam_user, other_user):
            _calendar_grant(session, user=user, can_manage=True)
        for user in (jo_user, viewer):
            _calendar_grant(session, user=user, can_manage=False)
        session.add_all(
            [
                UserModuleAccess(
                    user_id=parent_admin.id,
                    module_key="homeschool",
                    can_view=True,
                    can_manage=True,
                ),
                UserModuleAccess(
                    user_id=second_parent.id,
                    module_key="homeschool",
                    can_view=True,
                    can_manage=True,
                ),
            ]
        )

        subject = HomeschoolSubject(
            household_id=household_id,
            name="Literature",
            color="#6f4cc3",
            active=True,
        )
        session.add(subject)
        session.flush()

        historical_attendance = HomeschoolAttendance(
            household_id=household_id,
            child_id=sam_child.id,
            subject_id=subject.id,
            date=historical_attendance_day,
            present=True,
            comment=historical_attendance_comment,
        )
        session.add(historical_attendance)
        session.flush()

        main_members = sync_household_members(session, household_id=household_id)
        other_members = sync_household_members(session, household_id=other_household_id)
        by_child = {member.child_id: member for member in main_members if member.child_id}
        by_user = {member.user_id: member for member in main_members if member.user_id}
        other_member = next(member for member in other_members if member.user_id == other_user.id)
        sam_member = by_child[sam_child.id]
        jo_member = by_child[jo_child.id]
        no_login_member = by_child[no_login_child.id]
        admin_member = by_user[parent_admin.id]
        second_parent_member = by_user[second_parent.id]
        viewer_member = by_user[viewer.id]

        conflict = _event(
            household_id=household_id,
            creator_id=jo_member.id,
            title="Jo private piano",
            start=conflict_start,
            end=conflict_end,
            timezone=timezone,
            scope="personal",
        )
        other_event = _event(
            household_id=other_household_id,
            creator_id=other_member.id,
            title=f"Other household secret {suffix}",
            start=event_start,
            end=event_end,
            timezone=timezone,
            scope="personal",
        )
        display_events = []
        for private_title, safe_label, start, end, all_day in display_specs:
            display_event = _event(
                household_id=household_id,
                creator_id=admin_member.id,
                title=private_title,
                start=start,
                end=end,
                timezone=timezone,
                scope="selected",
                all_day=all_day,
            )
            display_event.screen_mode = "safe_label"
            display_event.screen_safe_label = safe_label
            display_events.append(display_event)
        session.add_all([conflict, other_event, *display_events])
        session.flush()
        display_access = []
        for display_event in display_events:
            display_access.extend(
                [
                    CalendarEventGrant(
                        event_id=display_event.id,
                        member_id=sam_member.id,
                        household_id=household_id,
                        permission="view",
                    ),
                    CalendarEventParticipant(
                        event_id=display_event.id,
                        member_id=sam_member.id,
                        household_id=household_id,
                        role="required",
                        response="going",
                    ),
                ]
            )
        session.add_all(
            [
                CalendarEventGrant(
                    event_id=conflict.id,
                    member_id=jo_member.id,
                    household_id=household_id,
                    permission="edit",
                ),
                CalendarEventParticipant(
                    event_id=conflict.id,
                    member_id=jo_member.id,
                    household_id=household_id,
                    role="required",
                    response="going",
                ),
                CalendarEventGrant(
                    event_id=other_event.id,
                    member_id=other_member.id,
                    household_id=other_household_id,
                    permission="edit",
                ),
                CalendarEventParticipant(
                    event_id=other_event.id,
                    member_id=other_member.id,
                    household_id=other_household_id,
                    role="required",
                    response="going",
                ),
                *display_access,
            ]
        )
        session.commit()

    login = lambda key: Login(emails[key], password)  # noqa: E731
    fixture = CalendarSmokeFixture(
        household_id=household_id,
        other_household_id=other_household_id,
        parent_admin=login("admin"),
        second_parent=login("second"),
        sam=login("sam"),
        jo=login("jo"),
        viewer=login("viewer"),
        other_household_account=login("other"),
        sam_member_id=sam_member.id,
        jo_member_id=jo_member.id,
        no_login_student_member_id=no_login_member.id,
        parent_admin_member_id=admin_member.id,
        second_parent_member_id=second_parent_member.id,
        viewer_member_id=viewer_member.id,
        viewer_user_id=viewer.id,
        sam_child_id=sam_child.id,
        other_member_id=other_member.id,
        other_event_id=other_event.id,
        jo_conflict_event_id=conflict.id,
        homeschool_subject_id=str(subject.id),
        historical_attendance_id=historical_attendance.id,
        historical_attendance_date=historical_attendance_date,
        historical_attendance_comment=historical_attendance_comment,
        display_safe_label=display_safe_label,
        display_safe_labels=[spec[1] for spec in display_specs],
        display_private_titles=[spec[0] for spec in display_specs],
        display_source_event_ids=[event.id for event in display_events],
        event_date=event_date,
        event_start=event_start,
        event_end=event_end,
        conflict_start=conflict_start,
        conflict_end=conflict_end,
        event_title=event_title,
        share_title=share_title,
        timezone=timezone,
    )
    print(json.dumps(asdict(fixture)))


if __name__ == "__main__":
    main()
