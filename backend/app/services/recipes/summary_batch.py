"""Bounded-query recipe summary serialization for list endpoints."""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.recipes import (
    Recipe,
    RecipeCategory,
    RecipeCategoryLink,
    RecipeFeedback,
    RecipeIngredient,
    RecipeTag,
    RecipeTagLink,
)
from app.services.recipes.serialization import (
    category_dict,
    parent_label,
    recipe_base_dict,
    tag_dict,
)


def summary_dicts(session: Session, recipes: Sequence[Recipe]) -> list[dict[str, object]]:
    """Serialize summaries without per-recipe SQL.

    Callers bound ``recipes`` to at most 50 for paged APIs and fixed-size chunks
    for the legacy list. Link-table constraints guarantee that category/tag
    fanout is preserved without duplicate child rows.
    """
    if not recipes:
        return []
    recipe_ids = [recipe.id for recipe in recipes]

    categories: dict[int, list[dict[str, object]]] = {
        recipe_id: [] for recipe_id in recipe_ids
    }
    for recipe_id, category in session.execute(
        select(RecipeCategoryLink.recipe_id, RecipeCategory)
        .join(RecipeCategory, RecipeCategory.id == RecipeCategoryLink.category_id)
        .where(RecipeCategoryLink.recipe_id.in_(recipe_ids))
        .order_by(RecipeCategoryLink.recipe_id, RecipeCategory.name, RecipeCategory.id)
    ):
        categories[recipe_id].append(category_dict(category))

    tags: dict[int, list[dict[str, object]]] = {recipe_id: [] for recipe_id in recipe_ids}
    for recipe_id, tag in session.execute(
        select(RecipeTagLink.recipe_id, RecipeTag)
        .join(RecipeTag, RecipeTag.id == RecipeTagLink.tag_id)
        .where(RecipeTagLink.recipe_id.in_(recipe_ids))
        .order_by(RecipeTagLink.recipe_id, RecipeTag.name, RecipeTag.id)
    ):
        tags[recipe_id].append(tag_dict(tag))

    ingredient_counts = dict(
        session.execute(
            select(RecipeIngredient.recipe_id, func.count(RecipeIngredient.id))
            .where(RecipeIngredient.recipe_id.in_(recipe_ids))
            .group_by(RecipeIngredient.recipe_id)
        ).all()
    )
    feedback_summaries: dict[int, dict[str, object]] = {
        recipe_id: {"average_rating": None, "rating_count": 0}
        for recipe_id in recipe_ids
    }
    for recipe_id, average_rating, rating_count in session.execute(
        select(
            RecipeFeedback.recipe_id,
            func.avg(RecipeFeedback.rating),
            func.count(RecipeFeedback.rating),
        )
        .where(
            RecipeFeedback.recipe_id.in_(recipe_ids),
            RecipeFeedback.rating.is_not(None),
        )
        .group_by(RecipeFeedback.recipe_id)
    ):
        feedback_summaries[recipe_id] = {
            "average_rating": round(float(average_rating), 2),
            "rating_count": rating_count,
        }

    output: list[dict[str, object]] = []
    for recipe in recipes:
        data = recipe_base_dict(recipe)
        data["creator_label"] = parent_label(recipe.owner_user_id)
        data["categories"] = categories[recipe.id]
        data["tags"] = tags[recipe.id]
        data["ingredient_count"] = ingredient_counts.get(recipe.id, 0)
        data["feedback_summary"] = feedback_summaries[recipe.id]
        output.append(data)
    return output


__all__ = ["summary_dicts"]
