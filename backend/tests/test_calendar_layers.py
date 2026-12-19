from __future__ import annotations

from datetime import date, datetime, timedelta, UTC
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import event, select

from household_fixtures import household_with_owner

from app.config import Settings
from app.db import get_engine, get_session_factory, initialize_database
from app.models.calendar import (
    CalendarEvent,
    CalendarEventParticipant,
    CalendarEventSourceLink,
    CalendarMember,
)
from app.models.chores import Chore, ChoreAllowedChild, Submission, SubmissionItem
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    ScheduleMode,
    SubmissionStatus,
    UserRole,
)
from app.models.homeschool import HomeschoolAttendance, HomeschoolSubject
from app.models.family_tree import (
    FamilyTreeCollection,
    FamilyTreeIdentityLink,
    FamilyTreePerson,
)
from app.models.identity import Child, User
from app.models.modules import HouseholdModuleAccess, Module, UserModuleAccess
from app.models.recipes import Recipe
from app.services.calendar.layers import pack_links, project_layers, validate_links
from app.services.calendar.layers_chores import chore_counts_for_display
from app.services.modules import ModuleService


def _settings(path: Path) -> Settings:
    return Settings(
        app_env="test",
        database_url=f"sqlite:///{path}",
        secret_key="a" * 32,
        log_level="INFO",
        session_cookie_secure=False,
    )


def _member(household_id: int, *, child_id: int | None = None, user_id: int | None = None, name: str):
    return CalendarMember(
        id=str(uuid4()),
        household_id=household_id,
        kind="child" if child_id is not None else "parent",
        child_id=child_id,
        user_id=user_id,
        display_name=name,
        accent="#3569a8",
        active_from=date(2026, 1, 1),
    )


@pytest.fixture
def layers_db(tmp_path: Path):
    settings = _settings(tmp_path / "layers.db")
    initialize_database(settings)
    factory = get_session_factory(settings.database_url)
    with factory() as session:
        home = household_with_owner(session, name="Home", timezone="UTC")
        other = household_with_owner(session, name="Other", timezone="UTC")
        parent = session.get(User, home.owner_user_id)
        assert parent is not None
        parent.role = UserRole.PARENT_ADMIN
        parent.email = "parent@example.test"
        other_parent = User(
            household_id=home.id,
            email="other-parent@example.test",
            password_hash="hash",
            role=UserRole.PARENT,
            active=True,
        )
        child_one = Child(household_id=home.id, name="Avery", active=True)
        child_two = Child(household_id=home.id, name="Blake", active=True)
        child_three = Child(household_id=home.id, name="Casey", active=True)
        foreign_child = Child(household_id=other.id, name="Hidden", active=True)
        session.add_all([other_parent, child_one, child_two, child_three, foreign_child])
        session.flush()
        child_user = User(
            household_id=home.id,
            email="avery@example.test",
            password_hash="hash",
            role=UserRole.CHILD,
            child_id=child_one.id,
            active=True,
        )
        session.add(child_user)
        session.flush()
        parent_member = _member(home.id, user_id=parent.id, name="Parent")
        other_parent_member = _member(home.id, user_id=other_parent.id, name="Other parent")
        child_one_member = _member(home.id, child_id=child_one.id, name=child_one.name)
        child_two_member = _member(home.id, child_id=child_two.id, name=child_two.name)
        child_three_member = _member(home.id, child_id=child_three.id, name=child_three.name)
        session.add_all([parent_member, other_parent_member, child_one_member, child_two_member, child_three_member])
        modules = ModuleService()
        modules.ensure_catalog(session)
        session.add(HouseholdModuleAccess(household_id=home.id, module_key="calendar", enabled=True))
        session.add(HouseholdModuleAccess(household_id=other.id, module_key="calendar", enabled=True))
        subject = HomeschoolSubject(
            household_id=home.id, name="Science", color="#123456", active=True
        )
        foreign_subject = HomeschoolSubject(
            household_id=other.id, name="Private", color="#654321", active=True
        )
        session.add_all([subject, foreign_subject])
        session.flush()
        session.add(
            HomeschoolAttendance(
                household_id=home.id,
                child_id=child_one.id,
                subject_id=subject.id,
                date=date(2026, 12, 18),
                present=True,
                comment="Private reading notes",
            )
        )
        family_module = session.get(Module, "family-tree")
        assert family_module is not None
        family_module.enabled = True
        shared = Chore(
            household_id=home.id,
            name="Shared kitchen reset",
            reward_cents=999_999,
            start_date=date(2026, 12, 18),
            schedule_mode=ScheduleMode.ONCE,
            completion_mode=CompletionMode.SHARED,
            assignment_mode=AssignmentMode.STATIC,
        )
        sibling = Chore(
            household_id=home.id,
            name="Blake only",
            reward_cents=500,
            start_date=date(2026, 12, 18),
            schedule_mode=ScheduleMode.ONCE,
            completion_mode=CompletionMode.PER_CHILD,
            assignment_mode=AssignmentMode.STATIC,
        )
        private_parent = Chore(
            household_id=home.id,
            owner_user_id=parent.id,
            name="Private parent task",
            reward_cents=0,
            start_date=date(2026, 12, 18),
            schedule_mode=ScheduleMode.ONCE,
            completion_mode=CompletionMode.PER_CHILD,
            assignment_mode=AssignmentMode.STATIC,
        )
        session.add_all([shared, sibling, private_parent])
        session.flush()
        session.add(ChoreAllowedChild(chore_id=sibling.id, child_id=child_two.id))
        recipe = Recipe(
            household_id=home.id,
            owner_user_id=parent.id,
            title="Soup",
            description="Secret ingredients",
        )
        session.add(recipe)
        session.commit()
        yield {
            "settings": settings,
            "factory": factory,
            "home": home.id,
            "other": other.id,
            "parent": parent.id,
            "other_parent": other_parent.id,
            "child_user": child_user.id,
            "child_one": child_one.id,
            "child_two": child_two.id,
            "child_three": child_three.id,
            "parent_member": parent_member.id,
            "other_parent_member": other_parent_member.id,
            "child_one_member": child_one_member.id,
            "child_two_member": child_two_member.id,
            "child_three_member": child_three_member.id,
            "subject": subject.id,
            "foreign_subject": foreign_subject.id,
            "recipe": recipe.id,
            "shared_chore": shared.id,
        }


def test_layers_projection_redacts_private_source_fields_and_has_no_side_effects(layers_db) -> None:
    with layers_db["factory"]() as session:
        actor = session.get(User, layers_db["parent"])
        assert actor is not None
        before = (len(session.new), len(session.dirty), len(session.deleted))
        result = project_layers(
            session,
            actor=actor,
            start=date(2026, 12, 18),
            end=date(2026, 12, 19),
            timezone="UTC",
            member_ids=[],
            requested_layers={"attendance", "chores"},
        )
        after = (len(session.new), len(session.dirty), len(session.deleted))

    assert before == after == (0, 0, 0)
    payload = result.model_dump(mode="json", exclude_none=True)
    assert {item["title"] for item in payload["items"]} == {
        "Science",
        "Shared kitchen reset",
        "Blake only",
        "Private parent task",
    }
    serialized = str(payload)
    assert "Private reading notes" not in serialized
    assert "999999" not in serialized
    assert "reward" not in serialized
    attendance = next(item for item in payload["items"] if item["layer"] == "attendance")
    assert attendance["member_ids"] == [layers_db["child_one_member"]]
    assert attendance["href"] == (
        f"/homeschool?attendance=2026-12-18&child={layers_db['child_one']}"
    )


def test_child_chore_projection_is_self_scoped_and_hides_parent_and_sibling_tasks(layers_db) -> None:
    with layers_db["factory"]() as session:
        actor = session.get(User, layers_db["child_user"])
        assert actor is not None
        session.add(
            HouseholdModuleAccess(
                household_id=layers_db["home"], module_key="homeschool", enabled=True
            )
        )
        session.add(
            UserModuleAccess(
                user_id=actor.id,
                module_key="homeschool",
                can_view=True,
                can_manage=True,
            )
        )
        session.flush()
        result = project_layers(
            session,
            actor=actor,
            start=date(2026, 12, 18),
            end=date(2026, 12, 19),
            timezone="UTC",
            member_ids=[layers_db["child_one_member"]],
            requested_layers={"chores", "attendance"},
        )

    assert [item.title for item in result.items] == ["Shared kitchen reset"]
    assert result.items[0].member_ids == [layers_db["child_one_member"]]
    assert {summary.layer: summary.status for summary in result.source_summaries} == {
        "attendance": "disabled",
        "chores": "complete",
    }


def test_attendance_projection_pages_the_complete_range_with_numeric_child_links(
    layers_db,
) -> None:
    start = date(2026, 12, 1)
    end = date(2027, 2, 1)
    with layers_db["factory"]() as session:
        subjects = [
            HomeschoolSubject(
                household_id=layers_db["home"],
                name=f"Paged subject {index}",
                color=f"#{index + 1:06x}",
                active=True,
            )
            for index in range(9)
        ]
        session.add_all(subjects)
        session.flush()
        session.add_all(
            HomeschoolAttendance(
                household_id=layers_db["home"],
                child_id=layers_db["child_one"],
                subject_id=subject.id,
                date=start + timedelta(days=offset),
                present=True,
                comment="Synthetic paging fixture",
            )
            for subject in subjects
            for offset in range((end - start).days)
        )
        session.commit()
        actor = session.get(User, layers_db["parent"])
        assert actor is not None

        cursor = None
        items = []
        while True:
            result = project_layers(
                session,
                actor=actor,
                start=start,
                end=end,
                timezone="UTC",
                member_ids=[layers_db["child_one_member"]],
                requested_layers={"attendance"},
                cursor=cursor,
                limit=125,
            )
            items.extend(result.items)
            assert result.source_summaries[0].status == "complete"
            assert result.source_summaries[0].count == 559
            cursor = result.next_cursor
            if cursor is None:
                break

    assert len(items) == 559
    assert len({item.id for item in items}) == 559
    assert all(
        item.href is not None
        and f"child={layers_db['child_one']}" in item.href
        and "member_id=" not in item.href
        for item in items
    )


def test_school_and_recipe_link_validation_enforces_attendees_modules_and_household(layers_db) -> None:
    with layers_db["factory"]() as session:
        actor = session.get(User, layers_db["parent"])
        assert actor is not None
        values = validate_links(
            session,
            household_id=layers_db["home"],
            identity=actor,
            links={
                "school_link": {
                    "student_member_ids": [layers_db["child_one_member"]],
                    "subject_ids": [str(layers_db["subject"])],
                },
                "source_links": [
                    {"kind": "recipe", "source_id": str(layers_db["recipe"])}
                ],
                "attendee_member_ids": [layers_db["child_one_member"]],
            },
            attendee_member_ids={layers_db["child_one_member"]},
        )
        assert [value.kind for value in values] == ["school", "recipe"]
        assert values[1].label == "Soup"

        with pytest.raises(HTTPException) as cross_household:
            validate_links(
                session,
                household_id=layers_db["home"],
                identity=actor,
                links=[
                    {
                        "kind": "school",
                        "student_member_ids": [layers_db["child_one_member"]],
                        "subject_ids": [str(layers_db["foreign_subject"])],
                    }
                ],
                attendee_member_ids={layers_db["child_one_member"]},
            )
        assert cross_household.value.status_code == 404

        child = session.get(User, layers_db["child_user"])
        assert child is not None
        with pytest.raises(HTTPException) as forbidden:
            validate_links(
                session,
                household_id=layers_db["home"],
                identity=child,
                links=[
                    {
                        "kind": "school",
                        "student_member_ids": [layers_db["child_one_member"]],
                        "subject_ids": [],
                    }
                ],
                attendee_member_ids={layers_db["child_one_member"]},
            )
        assert forbidden.value.status_code == 403


def test_pack_links_rechecks_event_and_source_access_and_builds_school_backrefs(layers_db) -> None:
    with layers_db["factory"]() as session:
        parent = session.get(User, layers_db["parent"])
        other_parent = session.get(User, layers_db["other_parent"])
        assert parent is not None and other_parent is not None
        event_row = CalendarEvent(
            household_id=layers_db["home"],
            created_by_member_id=layers_db["parent_member"],
            organizer_member_id=layers_db["parent_member"],
            scope="family",
            title="School lunch",
            status="confirmed",
            busy_mode="busy",
            all_day=False,
            start_local="2026-12-18T10:00:00",
            end_local="2026-12-18T11:00:00",
            timezone="UTC",
            start_utc=datetime(2026, 12, 18, 10, tzinfo=UTC),
            end_utc=datetime(2026, 12, 18, 11, tzinfo=UTC),
            school_link_json=(
                '{"student_member_ids":["'
                + layers_db["child_one_member"]
                + '","'
                + layers_db["child_three_member"]
                + '"],"subject_ids":["'
                + str(layers_db["subject"])
                + '"]}'
            ),
        )
        session.add(event_row)
        session.flush()
        session.add(
            CalendarEventParticipant(
                event_id=event_row.id,
                household_id=layers_db["home"],
                member_id=layers_db["child_one_member"],
                role="required",
                response="needs_action",
            )
        )
        session.add(
            CalendarEventSourceLink(
                event_id=event_row.id,
                household_id=layers_db["home"],
                kind="recipe",
                source_id=str(layers_db["recipe"]),
                safe_label="Soup",
                source_revision="1",
            )
        )
        session.commit()

        owner_payload = pack_links(
            session,
            household_id=layers_db["home"],
            identity=parent,
            event_ids=[event_row.id],
        )[event_row.id]
        assert owner_payload["source_links"] == [
            {
                "kind": "recipe",
                "source_id": str(layers_db["recipe"]),
                "label": "Soup",
                "href": f"/recipes?recipe_id={layers_db['recipe']}",
            }
        ]
        assert owner_payload["school_link"]["student_member_ids"] == [
            layers_db["child_one_member"],
            layers_db["child_three_member"],
        ]
        assert owner_payload["school_link"]["attendance_backrefs"] == [
            {
                "child_id": str(layers_db["child_one"]),
                "date": "2026-12-18",
                "href": f"/homeschool?attendance=2026-12-18&child={layers_db['child_one']}",
                "can_view": True,
                "can_edit": True,
            },
            {
                "child_id": str(layers_db["child_three"]),
                "date": "2026-12-18",
                "href": f"/homeschool?attendance=2026-12-18&child={layers_db['child_three']}",
                "can_view": True,
                "can_edit": True,
            },
        ]

        session.add(
            UserModuleAccess(
                user_id=other_parent.id,
                module_key="homeschool",
                can_view=True,
                can_manage=False,
            )
        )
        session.commit()
        other_payload = pack_links(
            session,
            household_id=layers_db["home"],
            identity=other_parent,
            event_ids=[event_row.id],
        )[event_row.id]
        assert other_payload["source_links"] == []
        assert other_payload["school_link"]["attendance_backrefs"][0]["can_view"] is True
        assert other_payload["school_link"]["attendance_backrefs"][0]["can_edit"] is False

        stale_child = session.get(Child, layers_db["child_three"])
        assert stale_child is not None
        stale_child.active = False
        session.commit()
        stale_payload = pack_links(
            session,
            household_id=layers_db["home"],
            identity=parent,
            event_ids=[event_row.id],
        )[event_row.id]
        assert "school_link" not in stale_payload
        assert stale_payload["source_links"][0]["kind"] == "recipe"

        override = session.scalar(
            select(UserModuleAccess).where(
                UserModuleAccess.user_id == other_parent.id,
                UserModuleAccess.module_key == "homeschool",
            )
        )
        assert override is not None
        override.can_view = False
        session.commit()
        disabled_payload = pack_links(
            session,
            household_id=layers_db["home"],
            identity=other_parent,
            event_ids=[event_row.id],
        )[event_row.id]
        assert "school_link" not in disabled_payload
        assert disabled_payload["source_links"] == []


def test_family_dates_require_parent_module_access_and_precise_day_facts(layers_db) -> None:
    with layers_db["factory"]() as session:
        session.add(
            HouseholdModuleAccess(
                household_id=layers_db["home"], module_key="family-tree", enabled=True
            )
        )
        collection = FamilyTreeCollection(
            household_id=layers_db["home"], title="Family", revision=1
        )
        session.add(collection)
        session.flush()
        precise = FamilyTreePerson(
            household_id=layers_db["home"],
            collection_id=collection.id,
            facts={
                "display_name": "Morgan",
                "birth_date": {
                    "value": "2001-12-18",
                    "precision": "day",
                    "uncertain": False,
                },
            },
            search_text="Morgan",
        )
        imprecise = FamilyTreePerson(
            household_id=layers_db["home"],
            collection_id=collection.id,
            facts={
                "display_name": "Private year only",
                "birth_date": {
                    "value": "2002",
                    "precision": "year",
                    "uncertain": False,
                },
            },
            search_text="Private year only",
        )
        session.add_all([precise, imprecise])
        session.flush()
        session.add(
            FamilyTreeIdentityLink(
                household_id=layers_db["home"],
                collection_id=collection.id,
                person_id=precise.id,
                child_id=layers_db["child_one"],
            )
        )
        session.commit()
        parent = session.get(User, layers_db["parent"])
        assert parent is not None
        result = project_layers(
            session,
            actor=parent,
            start=date(2026, 12, 18),
            end=date(2026, 12, 19),
            timezone="UTC",
            member_ids=[],
            requested_layers={"birthdays"},
        )
        assert [(item.title, item.status) for item in result.items] == [
            ("Morgan birthday", "birthday")
        ]
        assert "2001" not in str(result.model_dump(mode="json"))
        assert result.items[0].member_ids == [layers_db["child_one_member"]]
        hidden_by_filter = project_layers(
            session,
            actor=parent,
            start=date(2026, 12, 18),
            end=date(2026, 12, 19),
            timezone="UTC",
            member_ids=[layers_db["child_two_member"]],
            requested_layers={"birthdays"},
        )
        assert hidden_by_filter.items == []

        validated = validate_links(
            session,
            household_id=layers_db["home"],
            identity=parent,
            links=[
                {
                    "kind": "family_date",
                    "source_id": f"person:{precise.id}:birth_date",
                }
            ],
        )
        assert validated[0].label == "Morgan birthday"

        child = session.get(User, layers_db["child_user"])
        assert child is not None
        child_result = project_layers(
            session,
            actor=child,
            start=date(2026, 12, 18),
            end=date(2026, 12, 19),
            timezone="UTC",
            member_ids=[],
            requested_layers={"birthdays"},
        )
        assert child_result.items == []
        assert child_result.source_summaries[0].status == "disabled"


def test_discovery_and_chore_source_links_recheck_child_permission(layers_db) -> None:
    with layers_db["factory"]() as session:
        session.add(
            HouseholdModuleAccess(
                household_id=layers_db["home"], module_key="discovery-lab", enabled=True
            )
        )
        session.commit()
        parent = session.get(User, layers_db["parent"])
        child = session.get(User, layers_db["child_user"])
        assert parent is not None and child is not None
        discovery = validate_links(
            session,
            household_id=layers_db["home"],
            identity=parent,
            links=[{"kind": "discovery_activity", "source_id": "orbital-mechanics"}],
            attendee_member_ids={layers_db["child_one_member"]},
        )
        assert discovery[0].kind == "discovery_activity"
        assert discovery[0].label

        shared = validate_links(
            session,
            household_id=layers_db["home"],
            identity=child,
            links=[
                {
                    "kind": "chore_reservation",
                    "source_id": str(layers_db["shared_chore"]),
                }
            ],
        )
        assert shared[0].label == "Shared kitchen reset"


def test_chore_display_aggregate_is_complete_content_free_and_query_count_is_constant(layers_db) -> None:
    engine = get_engine(layers_db["settings"].database_url)
    statements: list[str] = []

    def count_queries(_connection, _cursor, statement, _parameters, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", count_queries)
    try:
        with layers_db["factory"]() as session:
            counts = chore_counts_for_display(
                session,
                household_id=layers_db["home"],
                start=date(2026, 12, 18),
                end=date(2027, 2, 18),
                allowed_child_ids={layers_db["child_one"], layers_db["child_two"]},
            )
    finally:
        event.remove(engine, "before_cursor_execute", count_queries)

    assert [value.model_dump(mode="json") for value in counts] == [
        {"date": "2026-12-18", "count": 2}
    ]
    assert len(statements) <= 11
    assert all("transactions" not in statement.lower() for statement in statements)
