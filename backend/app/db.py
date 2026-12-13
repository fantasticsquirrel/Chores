from __future__ import annotations

from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from sqlite3 import Connection as SQLiteConnection
from urllib.parse import urlparse

from sqlalchemy import (
    DateTime,
    MetaData,
    create_engine,
    event,
    inspect,
    select,
    text,
    update,
)
from sqlalchemy.engine import Engine
from sqlalchemy.engine.url import make_url
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

from app.config import Settings, SettingsError

# Keep three connections available for readiness and independent short-lived
# sessions even when all HTTP request slots are in use.
REQUEST_CONNECTIONS = 12
RESERVE_CONNECTIONS = 3

NAMING_CONVENTION = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )


def _apply_sqlite_pragmas(dbapi_connection: object, _: object) -> None:
    if not isinstance(dbapi_connection, SQLiteConnection):
        return

    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA busy_timeout=5000")
    cursor.close()


@lru_cache(maxsize=1)
def get_engine(database_url: str) -> Engine:
    url = make_url(database_url)
    sqlite = url.get_backend_name() == "sqlite"
    connect_args = {"check_same_thread": False} if sqlite else {}
    # In-memory SQLite uses a per-thread pool without overflow parameters.
    pool_options = {}
    if not sqlite or (url.database not in (None, "", ":memory:") and url.query.get("mode") != "memory"):
        pool_options = {"pool_size": REQUEST_CONNECTIONS, "max_overflow": RESERVE_CONNECTIONS}
    engine = create_engine(database_url, future=True, connect_args=connect_args, **pool_options)

    if sqlite:
        event.listen(engine, "connect", _apply_sqlite_pragmas)

    return engine


@lru_cache(maxsize=1)
def get_session_factory(database_url: str) -> sessionmaker:
    return sessionmaker(bind=get_engine(database_url), autoflush=False, autocommit=False, expire_on_commit=False)


def _invalidate_parent_resets_after_email_change(session: Session, flush_context, instances: object) -> None:
    """Invalidate recovery capability when a parent login identity changes.

    The reset tables may be absent when a historical migration fixture is in use;
    production starts only at Alembic head, while ordinary app sessions simply
    skip the safeguard until the reset migration exists.
    """
    del flush_context, instances
    from app.models import PasswordReset, PasswordResetDelivery, User
    from app.models.enums import UserRole

    changed_parent_ids = [
        user.id
        for user in session.dirty
        if isinstance(user, User)
        and user.id is not None
        and user.role in {UserRole.PARENT, UserRole.PARENT_ADMIN}
        and inspect(user).attrs.email.history.has_changes()
    ]
    if not changed_parent_ids:
        return

    connection = session.connection()
    if not inspect(connection).has_table("password_resets"):
        return

    now = datetime.now(UTC)
    reset_ids = list(
        session.scalars(
            select(PasswordReset.id).where(
                PasswordReset.user_id.in_(changed_parent_ids),
                PasswordReset.consumed_at.is_(None),
                PasswordReset.invalidated_at.is_(None),
            )
        )
    )
    if not reset_ids:
        return
    session.execute(
        update(PasswordReset)
        .where(PasswordReset.id.in_(reset_ids))
        .values(invalidated_at=now)
    )
    session.execute(
        update(PasswordResetDelivery)
        .where(
            PasswordResetDelivery.password_reset_id.in_(reset_ids),
            PasswordResetDelivery.kind == "reset_link",
            PasswordResetDelivery.status.in_(("pending", "retry", "processing")),
        )
        .values(status="cancelled", terminal_at=now, lease_expires_at=None, last_error_code="identity-changed")
    )


event.listen(Session, "before_flush", _invalidate_parent_resets_after_email_change)


def _ensure_sqlite_directory(database_url: str) -> None:
    if not database_url.startswith("sqlite"):
        return

    parsed = urlparse(database_url)
    raw_path = parsed.path
    if database_url.startswith("sqlite:///./"):
        raw_path = database_url.replace("sqlite:///", "", 1)

    db_path = Path(raw_path).expanduser().resolve()
    db_path.parent.mkdir(parents=True, exist_ok=True)


def initialize_database(settings: Settings) -> None:
    _ensure_sqlite_directory(settings.database_url)
    engine = get_engine(settings.database_url)

    if settings.is_production:
        _require_current_alembic_schema(engine)
        return

    from app.models import (
        ALL_MODELS,  # Imported lazily so metadata is fully registered.
    )

    _ = ALL_MODELS
    Base.metadata.create_all(bind=engine)
    _install_sqlite_runtime_guards(engine)


def _install_sqlite_runtime_guards(engine: Engine) -> None:
    if engine.dialect.name != "sqlite":
        return
    statements = [

        """CREATE TRIGGER IF NOT EXISTS trg_homeschool_subject_color_insert
        BEFORE INSERT ON homeschool_subjects
        WHEN EXISTS (
          SELECT 1 FROM homeschool_subjects AS existing
          WHERE existing.household_id=NEW.household_id
            AND (CASE
              WHEN length(trim(existing.color))=4 AND substr(trim(existing.color),1,1)='#'
              THEN lower('#' || substr(trim(existing.color),2,1) || substr(trim(existing.color),2,1)
                             || substr(trim(existing.color),3,1) || substr(trim(existing.color),3,1)
                             || substr(trim(existing.color),4,1) || substr(trim(existing.color),4,1))
              ELSE lower(trim(existing.color)) END)
              = (CASE
              WHEN length(trim(NEW.color))=4 AND substr(trim(NEW.color),1,1)='#'
              THEN lower('#' || substr(trim(NEW.color),2,1) || substr(trim(NEW.color),2,1)
                             || substr(trim(NEW.color),3,1) || substr(trim(NEW.color),3,1)
                             || substr(trim(NEW.color),4,1) || substr(trim(NEW.color),4,1))
              ELSE lower(trim(NEW.color)) END)
        )
        BEGIN SELECT RAISE(ABORT, 'subject color already used in household'); END""",
        """CREATE TRIGGER IF NOT EXISTS trg_homeschool_subject_color_update
        BEFORE UPDATE OF color, household_id ON homeschool_subjects
        WHEN (
          NEW.household_id != OLD.household_id
          OR (CASE
            WHEN length(trim(NEW.color))=4 AND substr(trim(NEW.color),1,1)='#'
            THEN lower('#' || substr(trim(NEW.color),2,1) || substr(trim(NEW.color),2,1)
                           || substr(trim(NEW.color),3,1) || substr(trim(NEW.color),3,1)
                           || substr(trim(NEW.color),4,1) || substr(trim(NEW.color),4,1))
            ELSE lower(trim(NEW.color)) END)
            != (CASE
            WHEN length(trim(OLD.color))=4 AND substr(trim(OLD.color),1,1)='#'
            THEN lower('#' || substr(trim(OLD.color),2,1) || substr(trim(OLD.color),2,1)
                           || substr(trim(OLD.color),3,1) || substr(trim(OLD.color),3,1)
                           || substr(trim(OLD.color),4,1) || substr(trim(OLD.color),4,1))
            ELSE lower(trim(OLD.color)) END)
        ) AND EXISTS (
          SELECT 1 FROM homeschool_subjects AS existing
          WHERE existing.household_id=NEW.household_id AND existing.id != OLD.id
            AND (CASE
              WHEN length(trim(existing.color))=4 AND substr(trim(existing.color),1,1)='#'
              THEN lower('#' || substr(trim(existing.color),2,1) || substr(trim(existing.color),2,1)
                             || substr(trim(existing.color),3,1) || substr(trim(existing.color),3,1)
                             || substr(trim(existing.color),4,1) || substr(trim(existing.color),4,1))
              ELSE lower(trim(existing.color)) END)
              = (CASE
              WHEN length(trim(NEW.color))=4 AND substr(trim(NEW.color),1,1)='#'
              THEN lower('#' || substr(trim(NEW.color),2,1) || substr(trim(NEW.color),2,1)
                             || substr(trim(NEW.color),3,1) || substr(trim(NEW.color),3,1)
                             || substr(trim(NEW.color),4,1) || substr(trim(NEW.color),4,1))
              ELSE lower(trim(NEW.color)) END)
        )
        BEGIN SELECT RAISE(ABORT, 'subject color already used in household'); END""",

        """CREATE TRIGGER IF NOT EXISTS trg_households_owner_update BEFORE UPDATE OF owner_user_id ON households
        WHEN NEW.owner_user_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM users WHERE id=NEW.owner_user_id AND household_id=NEW.id AND active=1
            AND role IN ('PARENT_ADMIN','PARENT'))
        BEGIN SELECT RAISE(ABORT, 'owner must be an active parent in the same household'); END""",
        """CREATE TRIGGER IF NOT EXISTS trg_users_protect_owner_update BEFORE UPDATE OF household_id, active, role ON users
        WHEN EXISTS (SELECT 1 FROM households WHERE owner_user_id=OLD.id)
          AND (NEW.household_id != OLD.household_id OR NEW.active != 1 OR NEW.role NOT IN ('PARENT_ADMIN','PARENT'))
        BEGIN SELECT RAISE(ABORT, 'current owner cannot be moved, deactivated, or demoted'); END""",
        """CREATE TRIGGER IF NOT EXISTS trg_users_protect_owner_delete BEFORE DELETE ON users
        WHEN EXISTS (SELECT 1 FROM households WHERE owner_user_id=OLD.id)
        BEGIN SELECT RAISE(ABORT, 'current owner cannot be deleted'); END""",
    ]
    for table in ("billing_events", "platform_audit_events", "support_case_notes"):
        statements.extend((
            f"CREATE TRIGGER IF NOT EXISTS trg_{table}_append_only_update BEFORE UPDATE ON {table} BEGIN SELECT RAISE(ABORT, 'append-only record'); END",
            f"CREATE TRIGGER IF NOT EXISTS trg_{table}_append_only_delete BEFORE DELETE ON {table} BEGIN SELECT RAISE(ABORT, 'append-only record'); END",
        ))
    with engine.begin() as connection:
        for statement in statements:
            connection.exec_driver_sql(statement)


def _require_current_alembic_schema(engine: Engine) -> None:
    """Fail closed when production was not migrated through the repository head."""
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    inspector = inspect(engine)
    if "alembic_version" not in inspector.get_table_names():
        raise SettingsError("Production database is not migrated; run alembic upgrade head before startup.")

    with engine.connect() as connection:
        current_revision = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one_or_none()

    backend_root = Path(__file__).resolve().parents[1]
    config = Config(str(backend_root / "alembic.ini"))
    config.set_main_option("script_location", str(backend_root / "alembic"))
    expected_revision = ScriptDirectory.from_config(config).get_current_head()
    if current_revision != expected_revision:
        raise SettingsError(
            "Production database schema is not current; run alembic upgrade head before startup "
            f"(current={current_revision or 'none'}, expected={expected_revision})."
        )
