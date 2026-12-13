"""Explicit household opt-in and recoverable Stripe checkout attempts."""

import sqlalchemy as sa
from alembic import op

revision = "20261213_0033"
down_revision = "20261031_0032"
branch_labels = None
depends_on = None


def upgrade():
    if not sa.inspect(op.get_bind()).has_table("household_payment_settings"):
        op.create_table(
            "household_payment_settings",
            sa.Column(
                "household_id",
                sa.Integer,
                sa.ForeignKey("households.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("enabled", sa.Boolean, nullable=False),
            sa.Column("checkout_id", sa.String(255)),
            sa.Column("attempt", sa.String(36)),
            sa.Column("checkout_price", sa.String(255)),
            sa.Column("locked_price", sa.String(255)),
            sa.Column("discounted", sa.Boolean, nullable=False),
            sa.Column("busy_until", sa.Integer, nullable=False),
        )
    if not sa.inspect(op.get_bind()).has_table("plan_rates"):
        op.create_table(
            "plan_rates",
            sa.Column("version", sa.Integer, primary_key=True, autoincrement=False),
            sa.Column("monthly", sa.Integer, nullable=False),
            sa.Column("annual", sa.Integer, nullable=False),
            sa.Column("monthly_price", sa.String(255), nullable=False, index=True),
            sa.Column("annual_price", sa.String(255), nullable=False, index=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )


def downgrade():
    op.drop_table("plan_rates")
    op.drop_table("household_payment_settings")
