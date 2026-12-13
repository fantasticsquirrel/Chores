"""Record one daily completion per child and exploration."""

from alembic import op
import sqlalchemy as sa

revision = "20261213_0034"
down_revision = "20261213_0033"
branch_labels = None
depends_on = None


def upgrade():
    if not sa.inspect(op.get_bind()).has_table("discovery_completions"):
        op.create_table(
            "discovery_completions",
            sa.Column("id", sa.Integer, primary_key=True),
            sa.Column("household_id", sa.Integer, nullable=False),
            sa.Column("child_id", sa.Integer, nullable=False),
            sa.Column("exploration_id", sa.String(80), nullable=False),
            sa.Column("title", sa.Text, nullable=False),
            sa.Column("subject", sa.Text, nullable=False),
            sa.Column("date", sa.Date, nullable=False),
            sa.Column("state", sa.String(20), nullable=False),
            sa.Column(
                "subject_id",
                sa.Integer,
                sa.ForeignKey("homeschool_subjects.id", ondelete="SET NULL"),
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(
                ["child_id", "household_id"],
                ["children.id", "children.household_id"],
                ondelete="CASCADE",
            ),
            sa.UniqueConstraint(
                "household_id",
                "child_id",
                "exploration_id",
                "date",
                name="uq_exploration_day",
            ),
        )
        op.create_index(
            "ix_discovery_pending",
            "discovery_completions",
            ["household_id", "state", "id"],
        )


def downgrade():
    op.drop_table("discovery_completions")
