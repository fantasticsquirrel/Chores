"""Actor-scoped recipe catalog, category, and tag operations."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.models.identity import User
from app.models.recipes import (
    Recipe,
    RecipeCategory,
    RecipeCategoryLink,
    RecipeIngredient,
    RecipeStep,
    RecipeTag,
    RecipeTagLink,
)
from app.schemas.recipes import (
    CreateRecipeCategoryRequest,
    CreateRecipeTagRequest,
    UpdateRecipeCategoryRequest,
    UpdateRecipeTagRequest,
)
from app.services.keyset_pagination import InvalidCursor, decode_cursor, encode_cursor
from app.services.recipes.ownership import get_category_for_owner, get_tag_for_owner
from app.services.recipes.summary_batch import summary_dicts


@dataclass(frozen=True)
class RecipePage:
    rows: list[Recipe]
    next_cursor: str | None


def list_owned_categories(session: Session, actor: User) -> list[RecipeCategory]:
    return list(
        session.scalars(
            select(RecipeCategory)
            .where(RecipeCategory.owner_user_id == actor.id)
            .order_by(RecipeCategory.name)
        )
    )


def create_owned_category(
    session: Session,
    actor: User,
    payload: CreateRecipeCategoryRequest,
) -> RecipeCategory:
    category = RecipeCategory(
        household_id=actor.household_id,
        owner_user_id=actor.id,
        **payload.model_dump(),
    )
    session.add(category)
    return category


def update_owned_category(
    session: Session,
    category_id: int,
    actor: User,
    payload: UpdateRecipeCategoryRequest,
) -> RecipeCategory:
    category = get_category_for_owner(session, category_id, actor)
    category.name = payload.name
    category.color = payload.color
    return category


def delete_owned_category(session: Session, category_id: int, actor: User) -> None:
    session.delete(get_category_for_owner(session, category_id, actor))


def list_owned_tags(session: Session, actor: User) -> list[RecipeTag]:
    return list(
        session.scalars(
            select(RecipeTag)
            .where(RecipeTag.owner_user_id == actor.id)
            .order_by(RecipeTag.name)
        )
    )


def create_owned_tag(
    session: Session,
    actor: User,
    payload: CreateRecipeTagRequest,
) -> RecipeTag:
    tag = RecipeTag(
        household_id=actor.household_id,
        owner_user_id=actor.id,
        **payload.model_dump(),
    )
    session.add(tag)
    return tag


def update_owned_tag(
    session: Session,
    tag_id: int,
    actor: User,
    payload: UpdateRecipeTagRequest,
) -> RecipeTag:
    tag = get_tag_for_owner(session, tag_id, actor)
    tag.name = payload.name
    return tag


def delete_owned_tag(session: Session, tag_id: int, actor: User) -> None:
    session.delete(get_tag_for_owner(session, tag_id, actor))


def list_household_recipes(
    session: Session,
    actor: User,
    *,
    query: str | None = None,
    category_id: int | None = None,
    tag_id: int | None = None,
    favorite: bool | None = None,
    min_rating: int | None = None,
    ingredient: str | None = None,
    active_only: bool = True,
) -> list[Recipe]:
    conditions = _recipe_conditions(
        actor,
        query=query,
        category_id=category_id,
        tag_id=tag_id,
        favorite=favorite,
        min_rating=min_rating,
        ingredient=ingredient,
        active_only=active_only,
    )
    stmt = select(Recipe).where(*conditions)
    return list(
        session.scalars(stmt.order_by(Recipe.title.asc(), Recipe.id.asc())).all()
    )


def list_household_recipe_summaries(
    session: Session,
    actor: User,
    *,
    query: str | None = None,
    category_id: int | None = None,
    tag_id: int | None = None,
    favorite: bool | None = None,
    min_rating: int | None = None,
    ingredient: str | None = None,
    active_only: bool = True,
) -> list[dict[str, object]]:
    recipes = list_household_recipes(
        session,
        actor,
        query=query,
        category_id=category_id,
        tag_id=tag_id,
        favorite=favorite,
        min_rating=min_rating,
        ingredient=ingredient,
        active_only=active_only,
    )
    summaries: list[dict[str, object]] = []
    for offset in range(0, len(recipes), 200):
        summaries.extend(summary_dicts(session, recipes[offset : offset + 200]))
    return summaries


def page_household_recipes(
    session: Session,
    actor: User,
    *,
    query: str | None = None,
    category_id: int | None = None,
    tag_id: int | None = None,
    favorite: bool | None = None,
    min_rating: int | None = None,
    ingredient: str | None = None,
    active_only: bool = True,
    cursor: str | None,
    limit: int,
) -> RecipePage:
    normalized_query = _normalized_filter_text(query)
    normalized_ingredient = _normalized_filter_text(ingredient)
    scope = {
        "endpoint": "recipes",
        "household_id": actor.household_id,
        "actor_id": actor.id,
        "query": normalized_query,
        "category_id": category_id,
        "tag_id": tag_id,
        "favorite": favorite,
        "min_rating": min_rating,
        "ingredient": normalized_ingredient,
        "active_only": active_only,
    }
    conditions = _recipe_conditions(
        actor,
        query=normalized_query,
        category_id=category_id,
        tag_id=tag_id,
        favorite=favorite,
        min_rating=min_rating,
        ingredient=normalized_ingredient,
        active_only=active_only,
    )
    stmt = select(Recipe.id, Recipe.title).where(*conditions)
    if cursor is not None:
        key = decode_cursor(cursor, scope=scope, key_length=2)
        if not isinstance(key[0], str) or not isinstance(key[1], int) or key[1] <= 0:
            raise InvalidCursor("Invalid cursor.")
        stmt = stmt.where(
            or_(
                Recipe.title > key[0],
                and_(Recipe.title == key[0], Recipe.id > key[1]),
            )
        )
    keys = list(
        session.execute(
            stmt.order_by(Recipe.title.asc(), Recipe.id.asc()).limit(limit + 1)
        ).all()
    )
    page_keys = keys[:limit]
    page_ids = [row.id for row in page_keys]
    rows_by_id = {
        row.id: row
        for row in session.scalars(select(Recipe).where(Recipe.id.in_(page_ids))).all()
    }
    rows = [rows_by_id[recipe_id] for recipe_id in page_ids]
    next_cursor = None
    if len(keys) > limit and page_keys:
        last = page_keys[-1]
        next_cursor = encode_cursor(scope=scope, key=[last.title, last.id])
    return RecipePage(rows=rows, next_cursor=next_cursor)


def _normalized_filter_text(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


def _recipe_conditions(
    actor: User,
    *,
    query: str | None,
    category_id: int | None,
    tag_id: int | None,
    favorite: bool | None,
    min_rating: int | None,
    ingredient: str | None,
    active_only: bool,
) -> list[object]:
    query = _normalized_filter_text(query)
    ingredient = _normalized_filter_text(ingredient)
    conditions: list[object] = [Recipe.household_id == actor.household_id]
    if active_only:
        conditions.append(Recipe.archived_at.is_(None))
    if favorite is not None:
        conditions.append(Recipe.favorite.is_(favorite))
    if min_rating is not None:
        conditions.append(Recipe.rating >= min_rating)
    if category_id is not None:
        conditions.append(
            Recipe.id.in_(
                select(RecipeCategoryLink.recipe_id).where(
                    RecipeCategoryLink.category_id == category_id
                )
            )
        )
    if tag_id is not None:
        conditions.append(
            Recipe.id.in_(
                select(RecipeTagLink.recipe_id).where(
                    RecipeTagLink.tag_id == tag_id
                )
            )
        )
    if ingredient:
        pattern = f"%{ingredient}%"
        conditions.append(
            select(RecipeIngredient.id)
            .where(
                RecipeIngredient.recipe_id == Recipe.id,
                RecipeIngredient.item.ilike(pattern),
            )
            .exists()
        )
    if query:
        pattern = f"%{query}%"
        conditions.append(
            or_(
                Recipe.title.ilike(pattern),
                Recipe.description.ilike(pattern),
                Recipe.source_name.ilike(pattern),
                Recipe.notes.ilike(pattern),
                select(RecipeStep.id)
                .where(
                    RecipeStep.recipe_id == Recipe.id,
                    RecipeStep.instruction.ilike(pattern),
                )
                .exists(),
            )
        )
    return conditions
