"""Strict handling for revision-owned tables found before their migration."""

from __future__ import annotations

from collections.abc import Callable, Iterable
import re
from typing import Any

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa
from sqlalchemy.engine import Connection


_NAMING_CONVENTION = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


def _normalized_sql(value: str | None) -> str | None:
    if value is None:
        return None
    return re.sub(r"\s+", " ", value.strip())


def _frozen(value: Any) -> Any:
    if isinstance(value, dict):
        return tuple(sorted((key, _frozen(item)) for key, item in value.items()))
    if isinstance(value, (list, tuple)):
        return tuple(_frozen(item) for item in value)
    return value


def _table_signature(inspector: sa.Inspector, table_name: str) -> tuple[Any, ...]:
    columns = tuple(
        sorted(
            (
                column["name"],
                str(column["type"]).upper(),
                column["nullable"],
                _normalized_sql(column.get("default")),
                column.get("primary_key", 0),
            )
            for column in inspector.get_columns(table_name)
        )
    )
    primary_key = inspector.get_pk_constraint(table_name)
    checks = tuple(
        sorted(
            (
                check.get("name"),
                _normalized_sql(check.get("sqltext")),
            )
            for check in inspector.get_check_constraints(table_name)
        )
    )
    unique_constraints = tuple(
        sorted(
            (
                constraint.get("name"),
                tuple(constraint.get("column_names") or ()),
            )
            for constraint in inspector.get_unique_constraints(table_name)
        )
    )
    foreign_keys = tuple(
        sorted(
            (
                foreign_key.get("name"),
                tuple(foreign_key.get("constrained_columns") or ()),
                foreign_key.get("referred_schema"),
                foreign_key.get("referred_table"),
                tuple(foreign_key.get("referred_columns") or ()),
                _frozen(foreign_key.get("options") or {}),
            )
            for foreign_key in inspector.get_foreign_keys(table_name)
        )
    )
    indexes = tuple(
        sorted(
            (
                index.get("name"),
                tuple(index.get("column_names") or ()),
                bool(index.get("unique")),
                _frozen(index.get("column_sorting") or {}),
                _frozen(index.get("dialect_options") or {}),
            )
            for index in inspector.get_indexes(table_name)
        )
    )
    return (
        columns,
        (
            primary_key.get("name"),
            tuple(primary_key.get("constrained_columns") or ()),
        ),
        checks,
        unique_constraints,
        foreign_keys,
        indexes,
    )


def _expected_signatures(
    create_tables: Callable[[Operations], None], table_names: frozenset[str]
) -> dict[str, tuple[Any, ...]]:
    engine = sa.create_engine("sqlite:///:memory:", future=True)
    try:
        with engine.connect() as connection:
            metadata = sa.MetaData(naming_convention=_NAMING_CONVENTION)
            context = MigrationContext.configure(
                connection=connection,
                opts={"target_metadata": metadata},
            )
            create_tables(Operations(context))
            inspector = sa.inspect(connection)
            actual_names = frozenset(inspector.get_table_names())
            if actual_names != table_names:
                raise RuntimeError(
                    "revision DDL inventory differs from its declared table group: "
                    f"expected={sorted(table_names)!r}, actual={sorted(actual_names)!r}"
                )
            return {
                table_name: _table_signature(inspector, table_name)
                for table_name in sorted(table_names)
            }
    finally:
        engine.dispose()


def create_or_validate_sqlite_group(
    operations: Operations,
    table_names: Iterable[str],
    create_tables: Callable[[Operations], None],
) -> None:
    """Create an absent revision group or strictly validate a complete one.

    A partial or malformed preexisting group is never repaired or accepted. The
    ordinary explicit DDL path remains unchanged when none of the tables exist,
    including its normal failure behavior for a colliding global index name.
    """

    bind: Connection = operations.get_bind()
    expected_names = frozenset(table_names)
    inspector = sa.inspect(bind)
    present_names = expected_names.intersection(inspector.get_table_names())
    if not present_names:
        create_tables(operations)
        return
    if present_names != expected_names:
        raise RuntimeError(
            "partial preexisting revision table group: "
            f"expected={sorted(expected_names)!r}, present={sorted(present_names)!r}"
        )
    if bind.dialect.name != "sqlite":
        raise RuntimeError("preexisting revision table validation is supported only for SQLite")

    expected = _expected_signatures(create_tables, expected_names)
    for table_name in sorted(expected_names):
        actual = _table_signature(inspector, table_name)
        if actual != expected[table_name]:
            raise RuntimeError(
                f"malformed preexisting revision table: {table_name}; "
                f"expected={expected[table_name]!r}; actual={actual!r}"
            )
