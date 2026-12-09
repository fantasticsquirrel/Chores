"""Add scoped keyset and reverse-link indexes for bounded list pages.

Revision ID: 20261209_0033
Revises: 20261031_0032
"""

from alembic import op


revision = "20261209_0033"
down_revision = "20261031_0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # These match the household scope plus stable keyset order used by the new
    # submission, managed-chore, and recipe page endpoints. The reverse link
    # indexes support category/tag EXISTS filters without scanning every link.
    op.create_index(
        "ix_submissions_household_id_id",
        "submissions",
        ["household_id", "id"],
        unique=False,
    )
    op.create_index(
        "ix_submissions_household_status_id",
        "submissions",
        ["household_id", "status", "id"],
        unique=False,
    )
    op.create_index(
        "ix_chores_household_name_id",
        "chores",
        ["household_id", "name", "id"],
        unique=False,
    )
    op.create_index(
        "ix_recipes_household_title_id",
        "recipes",
        ["household_id", "title", "id"],
        unique=False,
    )
    op.create_index(
        "ix_recipe_category_links_category_recipe",
        "recipe_category_links",
        ["category_id", "recipe_id"],
        unique=False,
    )
    op.create_index(
        "ix_recipe_tag_links_tag_recipe",
        "recipe_tag_links",
        ["tag_id", "recipe_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_recipe_tag_links_tag_recipe", table_name="recipe_tag_links")
    op.drop_index("ix_recipe_category_links_category_recipe", table_name="recipe_category_links")
    op.drop_index("ix_recipes_household_title_id", table_name="recipes")
    op.drop_index("ix_chores_household_name_id", table_name="chores")
    op.drop_index("ix_submissions_household_status_id", table_name="submissions")
    op.drop_index("ix_submissions_household_id_id", table_name="submissions")
