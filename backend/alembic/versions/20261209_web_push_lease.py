"""Add durable ownership for browser push queue claims.

Revision ID: 20261209_web_push_lease
Revises: 20261209_0033
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20261209_web_push_lease"
down_revision = "20261209_0033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable preserves old pending/processing rows. The worker assigns a new
    # owner token atomically when it first claims or reclaims one of them.
    op.add_column(
        "notification_delivery_attempts",
        sa.Column("lease_token", sa.String(length=64), nullable=True),
    )
    op.create_index(
        "uq_notification_delivery_attempts_lease_token",
        "notification_delivery_attempts",
        ["lease_token"],
        unique=True,
    )
    op.create_index(
        "ix_notification_delivery_attempts_queue_claim",
        "notification_delivery_attempts",
        ["channel", "status", "attempted_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_notification_delivery_attempts_queue_claim",
        table_name="notification_delivery_attempts",
    )
    op.drop_index(
        "uq_notification_delivery_attempts_lease_token",
        table_name="notification_delivery_attempts",
    )
    op.drop_column("notification_delivery_attempts", "lease_token")
