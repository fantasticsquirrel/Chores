from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, UTC
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import event, inspect, text

import app.api.chores as chores_api
import app.api.recipes as recipes_api
import app.api.workflow as workflow_api
from app.api.dependencies import get_current_user
from app.config import get_settings
from app.db import get_engine, get_session_factory, initialize_database
from app.main import app
from app.models import (
    Child,
    Chore,
    ChoreAllowedChild,
    ChoreRotationMember,
    Recipe,
    RecipeCategory,
    RecipeCategoryLink,
    RecipeFeedback,
    RecipeIngredient,
    RecipeTag,
    RecipeTagLink,
    Submission,
    SubmissionItem,
    User,
    UserModuleAccess,
)
from app.models.enums import (
    AssignmentMode,
    CompletionMode,
    ScheduleMode,
    SubmissionStatus,
    UserRole,
)
from app.modules import MODULE_RECIPES
from app.services.keyset_pagination import InvalidCursor, decode_cursor, encode_cursor
from app.services.modules import ModuleService
from household_fixtures import household_with_owner


@dataclass(frozen=True)
class PageEnvironment:
    database_url: str
    household_id: int
    other_household_id: int
    actor: User
    other_actor: User
    child_user: User
    child_ids: tuple[int, ...]
    category_ids: tuple[int, ...]
    tag_ids: tuple[int, ...]


@pytest.fixture
def page_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> PageEnvironment:
    database_url = f"sqlite:///{tmp_path / 'audit10-pages.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("SECRET_KEY", "audit10-test-secret-key-32-chars")
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()
    initialize_database(get_settings())
    session_factory = get_session_factory(database_url)
    with session_factory() as session:
        household = household_with_owner(session, name="Page home", timezone="UTC")
        other_household = household_with_owner(session, name="Other home", timezone="UTC")
        actor = session.get(User, household.owner_user_id)
        other_actor = session.get(User, other_household.owner_user_id)
        assert actor is not None
        assert other_actor is not None
        actor.email = "page-manager@example.test"
        other_actor.email = "other-manager@example.test"

        children = [
            Child(household_id=household.id, name=f"Child {index}", active=True)
            for index in range(3)
        ]
        session.add_all(children)
        session.flush()
        child_user = User(
            household_id=household.id,
            email="page-child@example.test",
            password_hash="unused",
            role=UserRole.CHILD,
            child_id=children[0].id,
        )
        session.add(child_user)
        categories = [
            RecipeCategory(
                household_id=household.id,
                owner_user_id=actor.id,
                name=f"Category {index}",
                color="#123456",
            )
            for index in range(2)
        ]
        tags = [
            RecipeTag(
                household_id=household.id,
                owner_user_id=actor.id,
                name=f"Tag {index}",
            )
            for index in range(2)
        ]
        session.add_all([*categories, *tags])
        session.flush()
        session.commit()
        environment = PageEnvironment(
            database_url=database_url,
            household_id=household.id,
            other_household_id=other_household.id,
            actor=actor,
            other_actor=other_actor,
            child_user=child_user,
            child_ids=tuple(child.id for child in children),
            category_ids=tuple(category.id for category in categories),
            tag_ids=tuple(tag.id for tag in tags),
        )
    yield environment
    app.dependency_overrides.clear()


def _seed_volume(environment: PageEnvironment, start: int, stop: int) -> None:
    session_factory = get_session_factory(environment.database_url)
    with session_factory() as session:
        chores: list[Chore] = []
        for index in range(start, stop):
            chore = Chore(
                household_id=environment.household_id,
                name=f"Managed chore {index % 7:02d}",
                reward_cents=100 + index,
                start_date=date(2026, 12, 1),
                schedule_mode=ScheduleMode.NONE,
                schedule_interval=None,
                schedule_unit=None,
                completion_mode=CompletionMode.PER_CHILD,
                assignment_mode=AssignmentMode.ROTATING,
                archived_at=datetime(2026, 12, 2, tzinfo=UTC) if index % 10 == 0 else None,
            )
            session.add(chore)
            chores.append(chore)
        session.flush()
        for chore in chores:
            for position, child_id in enumerate(environment.child_ids):
                session.add(ChoreAllowedChild(chore_id=chore.id, child_id=child_id))
                session.add(
                    ChoreRotationMember(
                        chore_id=chore.id,
                        child_id=child_id,
                        position=position,
                    )
                )

        recipes: list[tuple[int, Recipe]] = []
        for index in range(start, stop):
            recipe = Recipe(
                household_id=environment.household_id,
                owner_user_id=environment.actor.id,
                title=f"Recipe {index % 7:02d}",
                description="weeknight meal" if index % 2 == 0 else "weekend meal",
                source_name="Family",
                prep_minutes=5,
                cook_minutes=10,
                servings=4,
                yield_unit="",
                rating=5 if index % 2 == 0 else 3,
                favorite=index % 2 == 0,
                notes="Synthetic bounded row",
                archived_at=datetime(2026, 12, 2, tzinfo=UTC) if index % 10 == 0 else None,
            )
            session.add(recipe)
            recipes.append((index, recipe))
        session.flush()
        for index, recipe in recipes:
            category_id = environment.category_ids[index % 2]
            tag_id = environment.tag_ids[index % 2]
            session.add(RecipeCategoryLink(recipe_id=recipe.id, category_id=category_id))
            session.add(RecipeTagLink(recipe_id=recipe.id, tag_id=tag_id))
            for position in range(1, 4):
                session.add(
                    RecipeIngredient(
                        recipe_id=recipe.id,
                        position=position,
                        group_name="",
                        quantity=1,
                        unit="cup",
                        item="flour" if index % 2 == 0 else "rice",
                        preparation="",
                        note="",
                        is_optional=False,
                    )
                )
            for reviewer_index in range(2):
                session.add(
                    RecipeFeedback(
                        recipe_id=recipe.id,
                        household_id=environment.household_id,
                        reviewer_type="PARENT",
                        reviewer_key=f"parent:{reviewer_index}",
                        parent_user_id=environment.actor.id,
                        child_id=None,
                        rating=4 + reviewer_index,
                        verdict="good",
                        notes="",
                    )
                )

        session.flush()
        base_chore_ids = [chore.id for chore in chores[:3]]
        if len(base_chore_ids) < 3:
            base_chore_ids = list(
                session.scalars(
                    text(
                        "SELECT id FROM chores WHERE household_id=:household_id "
                        "ORDER BY id LIMIT 3"
                    ),
                    {"household_id": environment.household_id},
                ).all()
            )
        for index in range(start, stop):
            submission = Submission(
                household_id=environment.household_id,
                child_id=environment.child_ids[index % len(environment.child_ids)],
                for_date=date(2026, 12, 1),
                status=(
                    SubmissionStatus.PENDING
                    if index % 2 == 0
                    else SubmissionStatus.APPROVED
                ),
            )
            session.add(submission)
            session.flush()
            for chore_id in base_chore_ids:
                session.add(
                    SubmissionItem(
                        submission_id=submission.id,
                        chore_id=chore_id,
                        status=submission.status,
                    )
                )
        session.commit()


def _override_page_dependencies(actor: User) -> None:
    app.dependency_overrides[chores_api._REQUIRE_CHORES_PARENT] = lambda: actor
    app.dependency_overrides[workflow_api._REQUIRE_CHORES_PARENT] = lambda: actor
    app.dependency_overrides[recipes_api._require_recipes_access] = lambda: actor


def _select_trace(engine, request) -> tuple[Any, list[tuple[str, Any]]]:
    statements: list[tuple[str, Any]] = []

    def listener(_connection, _cursor, statement, parameters, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append((statement, parameters))

    event.listen(engine, "before_cursor_execute", listener)
    try:
        response = request()
    finally:
        event.remove(engine, "before_cursor_execute", listener)
    return response, statements


def _collect_pages(client: TestClient, url: str, params: dict[str, object]) -> list[dict[str, object]]:
    items: list[dict[str, object]] = []
    cursor: str | None = None
    while True:
        request_params = dict(params)
        if cursor is not None:
            request_params["cursor"] = cursor
        response = client.get(url, params=request_params)
        assert response.status_code == 200, response.text
        payload = response.json()
        items.extend(payload["items"])
        cursor = payload["next_cursor"]
        if cursor is not None:
            assert len(cursor) <= 2048
        if cursor is None:
            return items


def _noncanonical_proof_spelling(cursor: str) -> str:
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    body, proof = cursor.split(".")
    final_index = alphabet.index(proof[-1])
    assert final_index % 4 == 0
    return f"{body}.{proof[:-1]}{alphabet[final_index + 1]}"


def test_compact_cursor_round_trips_max_unicode_key_and_rejects_wrong_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("SECRET_KEY", "audit10-test-secret-key-32-chars")
    get_settings.cache_clear()
    title = "".join(chr(0x10000 + index) for index in range(255))
    scope = {
        "endpoint": "recipes",
        "household_id": 41,
        "actor_id": 73,
        "query": "filter:" + ("😀\x01" * 2048),
    }
    key = [title, 9223372036854775807]

    cursor = encode_cursor(scope=scope, key=key)

    assert len(cursor) <= 2048
    assert decode_cursor(cursor, scope=scope, key_length=2) == key
    with pytest.raises(InvalidCursor, match="Invalid cursor"):
        decode_cursor(cursor, scope={**scope, "actor_id": 74}, key_length=2)
    with pytest.raises(InvalidCursor, match="Invalid cursor"):
        decode_cursor(
            _noncanonical_proof_spelling(cursor),
            scope=scope,
            key_length=2,
        )


def test_paged_keysets_preserve_filters_ties_scope_and_end_markers(
    page_environment: PageEnvironment,
) -> None:
    _seed_volume(page_environment, 0, 31)
    _override_page_dependencies(page_environment.actor)
    with TestClient(app) as client:
        submission_params = {"status": "PENDING", "limit": 4}
        submission_items = _collect_pages(
            client, "/chore-api/submissions/page", submission_params
        )
        legacy_submissions = client.get(
            "/chore-api/submissions", params={"status": "PENDING"}
        ).json()
        assert [row["id"] for row in submission_items] == [
            row["id"] for row in legacy_submissions
        ]
        assert len({row["id"] for row in submission_items}) == len(submission_items)

        chore_params = {
            "household_id": page_environment.household_id,
            "active_only": False,
            "limit": 4,
        }
        chore_items = _collect_pages(client, "/chore-api/chores/page", chore_params)
        legacy_chores = client.get(
            "/chore-api/chores",
            params={"household_id": page_environment.household_id, "active_only": False},
        ).json()
        assert [row["id"] for row in chore_items] == [row["id"] for row in legacy_chores]
        assert [(row["name"], row["id"]) for row in chore_items] == sorted(
            (row["name"], row["id"]) for row in chore_items
        )

        recipe_params = {
            "query": "weeknight",
            "category_id": page_environment.category_ids[0],
            "tag_id": page_environment.tag_ids[0],
            "favorite": True,
            "min_rating": 5,
            "ingredient": "flour",
            "active_only": False,
            "limit": 3,
        }
        recipe_items = _collect_pages(client, "/chore-api/recipes/page", recipe_params)
        legacy_recipes = client.get("/chore-api/recipes", params=recipe_params).json()
        assert [row["id"] for row in recipe_items] == [row["id"] for row in legacy_recipes]
        assert [(row["title"], row["id"]) for row in recipe_items] == sorted(
            (row["title"], row["id"]) for row in recipe_items
        )

        first = client.get(
            "/chore-api/recipes/page", params={"limit": 3, "active_only": False}
        ).json()
        cursor = first["next_cursor"]
        assert isinstance(cursor, str)
        assert client.get(
            "/chore-api/recipes/page",
            params={"limit": 3, "active_only": True, "cursor": cursor},
        ).status_code == 422
        tampered = ("A" if cursor[0] != "A" else "B") + cursor[1:]
        assert client.get(
            "/chore-api/recipes/page",
            params={"limit": 3, "active_only": False, "cursor": tampered},
        ).status_code == 422
        assert client.get(
            "/chore-api/recipes/page",
            params={
                "limit": 3,
                "active_only": False,
                "cursor": _noncanonical_proof_spelling(cursor),
            },
        ).status_code == 422
        assert client.get(
            "/chore-api/recipes/page", params={"cursor": "not-a-cursor"}
        ).json() == {"detail": "Invalid cursor."}

        submission_first = client.get(
            "/chore-api/submissions/page", params={"status": "PENDING", "limit": 3}
        ).json()
        assert client.get(
            "/chore-api/submissions/page",
            params={"status": "APPROVED", "cursor": submission_first["next_cursor"]},
        ).status_code == 422
        chore_first = client.get(
            "/chore-api/chores/page",
            params={
                "household_id": page_environment.household_id,
                "active_only": False,
                "limit": 3,
            },
        ).json()
        assert client.get(
            "/chore-api/chores/page",
            params={
                "household_id": page_environment.household_id,
                "active_only": True,
                "cursor": chore_first["next_cursor"],
            },
        ).status_code == 422

        _override_page_dependencies(page_environment.other_actor)
        assert client.get(
            "/chore-api/recipes/page", params={"active_only": False, "cursor": cursor}
        ).status_code == 422
        assert client.get(
            "/chore-api/submissions/page",
            params={"status": "PENDING", "cursor": submission_first["next_cursor"]},
        ).status_code == 422
        assert client.get(
            "/chore-api/chores/page",
            params={
                "household_id": page_environment.other_household_id,
                "active_only": False,
                "cursor": chore_first["next_cursor"],
            },
        ).status_code == 422

        _override_page_dependencies(page_environment.actor)
        assert len(client.get("/chore-api/recipes/page").json()["items"]) == 20
        assert client.get("/chore-api/recipes/page", params={"limit": 51}).status_code == 422


def test_recipe_cursor_round_trips_long_unicode_key_and_stays_scope_bound(
    page_environment: PageEnvironment,
) -> None:
    title_and_filter = "A" + ("😀\x01" * 126) + "BZ"
    assert len(title_and_filter) == 255
    session_factory = get_session_factory(page_environment.database_url)
    with session_factory() as session:
        recipes = [
            Recipe(
                household_id=page_environment.household_id,
                owner_user_id=page_environment.actor.id,
                title=title_and_filter,
                description="",
                source_name="",
                prep_minutes=None,
                cook_minutes=None,
                servings=None,
                yield_unit="",
                rating=None,
                favorite=False,
                notes="",
            )
            for _ in range(2)
        ]
        session.add_all(recipes)
        session.commit()
        expected_ids = [recipe.id for recipe in recipes]

    _override_page_dependencies(page_environment.actor)
    params = {"query": title_and_filter, "limit": 1}
    with TestClient(app) as client:
        first_response = client.get("/chore-api/recipes/page", params=params)
        assert first_response.status_code == 200, first_response.text
        first = first_response.json()
        assert [item["id"] for item in first["items"]] == expected_ids[:1]
        cursor = first["next_cursor"]
        assert isinstance(cursor, str)
        assert len(cursor) <= 2048

        second_response = client.get(
            "/chore-api/recipes/page", params={**params, "cursor": cursor}
        )
        assert second_response.status_code == 200, second_response.text
        second = second_response.json()
        assert [item["id"] for item in second["items"]] == expected_ids[1:]
        assert second["next_cursor"] is None

        assert client.get(
            "/chore-api/recipes/page",
            params={"query": title_and_filter[:-1], "limit": 1, "cursor": cursor},
        ).status_code == 422

        _override_page_dependencies(page_environment.child_user)
        assert client.get(
            "/chore-api/recipes/page", params={**params, "cursor": cursor}
        ).status_code == 422

        _override_page_dependencies(page_environment.other_actor)
        assert client.get(
            "/chore-api/recipes/page", params={**params, "cursor": cursor}
        ).status_code == 422


def test_pages_have_volume_independent_query_row_and_wire_bounds_with_full_fanout(
    page_environment: PageEnvironment,
) -> None:
    _seed_volume(page_environment, 0, 30)
    _override_page_dependencies(page_environment.actor)
    engine = get_engine(page_environment.database_url)

    def measure(client: TestClient) -> dict[str, tuple[int, int, int, list[dict[str, object]]]]:
        calls = {
            "submissions": lambda: client.get(
                "/chore-api/submissions/page", params={"limit": 20}
            ),
            "chores": lambda: client.get(
                "/chore-api/chores/page",
                params={"household_id": page_environment.household_id, "limit": 20},
            ),
            "recipes": lambda: client.get(
                "/chore-api/recipes/page", params={"limit": 20}
            ),
        }
        results = {}
        for name, call in calls.items():
            response, statements = _select_trace(engine, call)
            assert response.status_code == 200, response.text
            payload = response.json()
            assert len(payload["items"]) == 20
            for _statement, parameters in statements:
                if isinstance(parameters, tuple):
                    assert len(parameters) <= 50
            results[name] = (
                len(statements),
                len(response.content),
                len(payload["items"]),
                payload["items"],
            )
        return results

    with TestClient(app) as client:
        small = measure(client)
        _seed_volume(page_environment, 30, 300)
        large = measure(client)

    assert {name: result[0] for name, result in small.items()} == {
        "submissions": 4,
        "chores": 4,
        "recipes": 6,
    }
    assert {name: result[0] for name, result in large.items()} == {
        name: result[0] for name, result in small.items()
    }
    for name in small:
        assert large[name][2] == small[name][2] == 20
        assert large[name][1] <= small[name][1] + 4_000

    for row in large["submissions"][3]:
        assert len(row["items"]) == 3
    for row in large["chores"][3]:
        assert len(row["allowed_child_ids"]) == 3
        assert len(row["rotation_order"]) == 3
    for row in large["recipes"][3]:
        assert len(row["categories"]) == 1
        assert len(row["tags"]) == 1
        assert row["ingredient_count"] == 3
        assert row["feedback_summary"]["rating_count"] == 2


def test_new_pages_retain_authz_and_hide_login_addresses_from_view_only_recipe_users(
    page_environment: PageEnvironment,
) -> None:
    _seed_volume(page_environment, 0, 3)
    with TestClient(app) as client:
        assert client.get("/chore-api/submissions/page").status_code == 401
        assert client.get(
            "/chore-api/chores/page",
            params={"household_id": page_environment.household_id},
        ).status_code == 401
        assert client.get("/chore-api/recipes/page").status_code == 401

        app.dependency_overrides[get_current_user] = lambda: page_environment.child_user
        assert client.get("/chore-api/submissions/page").status_code == 403
        assert client.get(
            "/chore-api/chores/page",
            params={"household_id": page_environment.household_id},
        ).status_code == 403
        assert client.get("/chore-api/recipes/page").status_code == 403

        app.dependency_overrides[get_current_user] = lambda: page_environment.actor
        session_factory = get_session_factory(page_environment.database_url)
        with session_factory() as session:
            ModuleService().ensure_catalog(session)
            session.add(
                UserModuleAccess(
                    user_id=page_environment.actor.id,
                    module_key=MODULE_RECIPES,
                    can_view=True,
                    can_manage=False,
                )
            )
            session.commit()
        response = client.get("/chore-api/recipes/page")
        assert response.status_code == 200, response.text
        assert "@example.test" not in response.text
        assert all("creator_email" not in row for row in response.json()["items"])
        assert all(row["creator_label"].startswith("Parent #") for row in response.json()["items"])


def test_keyset_indexes_are_migrated_and_selected_by_sqlite_plans(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    database_url = f"sqlite:///{tmp_path / 'audit10-indexes.sqlite'}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("SECRET_KEY", "audit10-index-test-secret-32chars")
    monkeypatch.setenv("SESSION_COOKIE_SECURE", "false")
    get_settings.cache_clear()

    backend_root = Path(__file__).resolve().parents[1]
    config = Config(str(backend_root / "alembic.ini"))
    config.set_main_option("script_location", str(backend_root / "alembic"))
    config.set_main_option("sqlalchemy.url", database_url)
    command.upgrade(config, "20261209_0033")

    engine = get_engine(database_url)
    expected_indexes = {
        "submissions": {
            "ix_submissions_household_id_id",
            "ix_submissions_household_status_id",
        },
        "chores": {"ix_chores_household_name_id"},
        "recipes": {"ix_recipes_household_title_id"},
        "recipe_category_links": {"ix_recipe_category_links_category_recipe"},
        "recipe_tag_links": {"ix_recipe_tag_links_tag_recipe"},
    }
    inspector = inspect(engine)
    for table_name, names in expected_indexes.items():
        assert names <= {index["name"] for index in inspector.get_indexes(table_name)}

    statements = {
        "ix_submissions_household_status_id": (
            "SELECT id FROM submissions WHERE household_id=1 AND status='PENDING' "
            "AND id>0 ORDER BY id LIMIT 21"
        ),
        "ix_chores_household_name_id": (
            "SELECT id,name FROM chores WHERE household_id=1 "
            "AND (name>'A' OR (name='A' AND id>0)) ORDER BY name,id LIMIT 21"
        ),
        "ix_recipes_household_title_id": (
            "SELECT id,title FROM recipes WHERE household_id=1 "
            "AND (title>'A' OR (title='A' AND id>0)) ORDER BY title,id LIMIT 21"
        ),
        "ix_recipe_category_links_category_recipe": (
            "SELECT recipe_id FROM recipe_category_links WHERE category_id=1"
        ),
        "ix_recipe_tag_links_tag_recipe": (
            "SELECT recipe_id FROM recipe_tag_links WHERE tag_id=1"
        ),
    }
    with engine.connect() as connection:
        for index_name, statement in statements.items():
            plan = " ".join(
                row[3]
                for row in connection.execute(text(f"EXPLAIN QUERY PLAN {statement}"))
            )
            assert index_name in plan
