from __future__ import annotations

from collections import defaultdict
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.identity import Child, User
from app.models.recipes import (
    Recipe,
    RecipeCategory,
    RecipeCategoryLink,
    RecipeComponent,
    RecipeFeedback,
    RecipeIngredient,
    RecipeStep,
    RecipeStepIngredientLink,
    RecipeTag,
    RecipeTagLink,
)


def category_dict(category: RecipeCategory) -> dict[str, object]:
    return {
        "id": category.id,
        "household_id": category.household_id,
        "owner_user_id": category.owner_user_id,
        "name": category.name,
        "color": category.color,
    }


def tag_dict(tag: RecipeTag) -> dict[str, object]:
    return {
        "id": tag.id,
        "household_id": tag.household_id,
        "owner_user_id": tag.owner_user_id,
        "name": tag.name,
    }


def recipe_base_dict(recipe: Recipe) -> dict[str, object]:
    return {
        "id": recipe.id,
        "household_id": recipe.household_id,
        "owner_user_id": recipe.owner_user_id,
        "parent_recipe_id": recipe.parent_recipe_id,
        "title": recipe.title,
        "description": recipe.description,
        "photo_url": recipe.photo_url,
        "source_name": recipe.source_name,
        "source_url": recipe.source_url,
        "prep_minutes": recipe.prep_minutes,
        "cook_minutes": recipe.cook_minutes,
        "servings": recipe.servings,
        "yield_quantity": recipe.yield_quantity,
        "yield_unit": recipe.yield_unit,
        "rating": recipe.rating,
        "favorite": recipe.favorite,
        "notes": recipe.notes,
        "archived_at": recipe.archived_at,
    }


def ingredient_dict(ingredient: RecipeIngredient) -> dict[str, object]:
    return {
        "id": ingredient.id,
        "recipe_id": ingredient.recipe_id,
        "position": ingredient.position,
        "group_name": ingredient.group_name,
        "quantity": ingredient.quantity,
        "unit": ingredient.unit,
        "item": ingredient.item,
        "preparation": ingredient.preparation,
        "note": ingredient.note,
        "is_optional": ingredient.is_optional,
    }


def step_ingredient_ids(session: Session, step_id: int) -> list[int]:
    return list(
        session.scalars(
            select(RecipeIngredient.id)
            .join(
                RecipeStepIngredientLink,
                RecipeStepIngredientLink.ingredient_id == RecipeIngredient.id,
            )
            .where(RecipeStepIngredientLink.step_id == step_id)
            .order_by(RecipeIngredient.position)
        )
    )


def step_dict(session: Session, step: RecipeStep) -> dict[str, object]:
    return {
        "id": step.id,
        "recipe_id": step.recipe_id,
        "position": step.position,
        "section": step.section,
        "instruction": step.instruction,
        "ingredient_position_refs": [],
        "ingredient_ids": step_ingredient_ids(session, step.id),
    }


def reviewer_name(session: Session, feedback: RecipeFeedback) -> str:
    if feedback.reviewer_type == "PARENT" and feedback.parent_user_id is not None:
        parent = session.get(User, feedback.parent_user_id)
        return parent.email if parent is not None else "Parent"
    if feedback.child_id is not None:
        child = session.get(Child, feedback.child_id)
        return child.name if child is not None else "Child"
    return "Family member"


def feedback_dict(session: Session, feedback: RecipeFeedback) -> dict[str, object]:
    return {
        "id": feedback.id,
        "recipe_id": feedback.recipe_id,
        "household_id": feedback.household_id,
        "reviewer_type": feedback.reviewer_type,
        "parent_user_id": feedback.parent_user_id,
        "child_id": feedback.child_id,
        "reviewer_name": reviewer_name(session, feedback),
        "rating": feedback.rating,
        "verdict": feedback.verdict,
        "notes": feedback.notes,
        "created_at": feedback.created_at,
    }


def recipe_feedback(session: Session, recipe_id: int) -> list[RecipeFeedback]:
    return list(
        session.scalars(
            select(RecipeFeedback)
            .where(RecipeFeedback.recipe_id == recipe_id)
            .order_by(RecipeFeedback.reviewer_type.desc(), RecipeFeedback.reviewer_key)
        )
    )


def summaries(session: Session, recipes: list[Recipe]) -> list[dict[str, object]]:
    """Preserve filter order and bound SQLite parameters on large cookbooks."""
    result = []
    for start in range(0, len(recipes), 500):
        batch = recipes[start : start + 500]
        ids = [r.id for r in batch]
        owners = dict(
            session.execute(
                select(User.id, User.email).where(
                    User.id.in_({r.owner_user_id for r in batch})
                )
            ).all()
        )
        categories = defaultdict(list)
        for rid, category in session.execute(
            select(RecipeCategoryLink.recipe_id, RecipeCategory)
            .join(RecipeCategory, RecipeCategory.id == RecipeCategoryLink.category_id)
            .where(RecipeCategoryLink.recipe_id.in_(ids))
            .order_by(RecipeCategory.name)
        ):
            categories[rid].append(category_dict(category))
        tags = defaultdict(list)
        for rid, tag in session.execute(
            select(RecipeTagLink.recipe_id, RecipeTag)
            .join(RecipeTag, RecipeTag.id == RecipeTagLink.tag_id)
            .where(RecipeTagLink.recipe_id.in_(ids))
            .order_by(RecipeTag.name)
        ):
            tags[rid].append(tag_dict(tag))
        counts = dict(
            session.execute(
                select(RecipeIngredient.recipe_id, func.count())
                .where(RecipeIngredient.recipe_id.in_(ids))
                .group_by(RecipeIngredient.recipe_id)
            ).all()
        )
        ratings = {
            rid: (round(avg, 2), count)
            for rid, avg, count in session.execute(
                select(
                    RecipeFeedback.recipe_id,
                    func.avg(RecipeFeedback.rating),
                    func.count(),
                )
                .where(
                    RecipeFeedback.recipe_id.in_(ids),
                    RecipeFeedback.rating.is_not(None),
                )
                .group_by(RecipeFeedback.recipe_id)
            )
        }
        for recipe in batch:
            average, count = ratings.get(recipe.id, (None, 0))
            result.append(
                {
                    **recipe_base_dict(recipe),
                    "creator_email": owners.get(
                        recipe.owner_user_id, "Unknown family member"
                    ),
                    "categories": categories[recipe.id],
                    "tags": tags[recipe.id],
                    "ingredient_count": counts.get(recipe.id, 0),
                    "feedback_summary": {
                        "average_rating": average,
                        "rating_count": count,
                    },
                }
            )
    return result


def summary_dict(session: Session, recipe: Recipe) -> dict[str, object]:
    return summaries(session, [recipe])[0]


def detail_dict(session: Session, recipe: Recipe) -> dict[str, object]:
    data = summary_dict(session, recipe)
    data["ingredients"] = [
        ingredient_dict(ingredient)
        for ingredient in session.scalars(
            select(RecipeIngredient)
            .where(RecipeIngredient.recipe_id == recipe.id)
            .order_by(RecipeIngredient.position)
        ).all()
    ]
    data["steps"] = [
        step_dict(session, step)
        for step in session.scalars(
            select(RecipeStep)
            .where(RecipeStep.recipe_id == recipe.id)
            .order_by(RecipeStep.position)
        ).all()
    ]
    components = session.execute(
        select(RecipeComponent, Recipe)
        .join(Recipe, Recipe.id == RecipeComponent.component_recipe_id)
        .where(
            RecipeComponent.parent_recipe_id == recipe.id,
            Recipe.household_id == recipe.household_id,
        )
        .order_by(RecipeComponent.label)
    ).all()
    data["components"] = [
        {
            "component_recipe_id": link.component_recipe_id,
            "label": link.label,
            "quantity": link.quantity,
            "unit": link.unit,
            "component_recipe": component,
        }
        for (link, _), component in zip(
            components, summaries(session, [r for _, r in components]), strict=True
        )
    ]
    variants = session.scalars(
        select(Recipe)
        .where(
            Recipe.household_id == recipe.household_id,
            Recipe.parent_recipe_id == recipe.id,
        )
        .order_by(Recipe.title)
    ).all()
    data["variants"] = summaries(session, list(variants))
    core = (
        session.get(Recipe, recipe.parent_recipe_id)
        if recipe.parent_recipe_id is not None
        else None
    )
    data["core_recipe"] = (
        summary_dict(session, core)
        if core and core.household_id == recipe.household_id
        else None
    )
    data["feedback"] = [
        feedback_dict(session, row) for row in recipe_feedback(session, recipe.id)
    ]
    return data
