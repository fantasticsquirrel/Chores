"""Owner-only operational directory and module switches, without content reads.

Read paths deliberately do not call catalog/billing seed-on-read helpers. Mutation
callers own commit/rollback; a write lock covers missing-row source defaults and
the global gate as well as the household flag and its append-only audit record.
"""
from sqlalchemy import case, String, cast, func, or_, select
from sqlalchemy.orm import Session

from fastapi import HTTPException

from app.models.billing import HouseholdEntitlement, PaymentSettings
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.models.modules import HouseholdModuleAccess, Module
from app.modules import AVAILABLE_MODULES, MODULE_ADMIN, MODULE_CALENDAR, AppModule
from app.services.modules import ModuleService, household_module_default_enabled
from app.services.ops.billing_reconciliation import get_household_or_404
from app.services.ops.platform_users import redact_email


def source_default(module_key: str) -> bool:
    # Global catalog rollout is separate from explicit household activation.
    return module_key != "family-tree"


def _module(module_key: str) -> AppModule:
    module = next((item for item in AVAILABLE_MODULES if item.key == module_key), None)
    if module is None:
        raise HTTPException(404, "Unknown module key.")
    return module


def _global_flags(db: Session) -> dict[str, bool]:
    stored = dict(db.execute(select(Module.key, Module.enabled)).all())
    return {module.key: stored.get(module.key, source_default(module.key)) for module in AVAILABLE_MODULES}


def overview(db: Session) -> dict:
    return {
        "household_count": db.scalar(select(func.count()).select_from(Household)),
        "account_count": db.scalar(select(func.count()).select_from(User)),
        "active_account_count": db.scalar(select(func.count()).select_from(User).where(User.active.is_(True))),
        "enabled_module_count": sum(_global_flags(db).values()),
        "module_count": len(AVAILABLE_MODULES),
    }


def list_households(db: Session, query: str, offset: int, limit: int,
                    payments: str | None = None, status: str | None = None) -> dict:
    statement = select(Household.id)
    if payments:
        enabled = select(PaymentSettings.household_id).where(PaymentSettings.enabled.is_(True))
        statement = statement.where(Household.id.in_(enabled) if payments == "on" else Household.id.not_in(enabled))
    if status:
        statement = statement.outerjoin(HouseholdEntitlement).where(
            func.coalesce(HouseholdEntitlement.status, "NONE") == status.upper()
        )
    normalized = query.strip().lower()
    if normalized:
        literal = normalized.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{literal}%"
        member_match = select(User.id).where(
            User.household_id == Household.id,
            User.role.in_([UserRole.PARENT, UserRole.PARENT_ADMIN]),
            User.email.ilike(pattern, escape="\\"),
        ).exists()
        statement = statement.where(or_(
            Household.name.ilike(pattern, escape="\\"),
            cast(Household.id, String) == normalized,
            member_match,
        ))
    total = db.scalar(select(func.count()).select_from(statement.subquery()))
    page = statement.order_by(Household.id).offset(offset).limit(limit).subquery()
    counts = (select(User.household_id, func.count().label("total"),
                     func.sum(case((User.active.is_(True), 1), else_=0)).label("active"))
              .join(page, page.c.id == User.household_id).group_by(User.household_id).subquery())
    rows = (select(Household, User.email, HouseholdEntitlement.status, counts.c.total, counts.c.active)
            .join(page, Household.id == page.c.id)
            .outerjoin(User, (User.id == Household.owner_user_id) & (User.household_id == Household.id))
            .outerjoin(HouseholdEntitlement, HouseholdEntitlement.household_id == Household.id)
            .outerjoin(counts, counts.c.household_id == Household.id).order_by(Household.id))
    items = []
    for household, email, billing, count, active in db.execute(rows):
        items.append({
            "id": household.id, "name": household.name, "timezone": household.timezone,
            "owner_email": redact_email(email) if email else "***",
            "billing_status": billing.value if billing else "none",
            "account_count": count or 0, "active_account_count": active or 0,
        })
    return {"items": items, "total": total, "offset": offset, "limit": limit}


def list_accounts(db: Session, household_id: int, offset: int, limit: int) -> dict:
    household = get_household_or_404(db, household_id)
    statement = select(User).where(User.household_id == household_id)
    total = db.scalar(select(func.count()).select_from(statement.subquery()))
    return {
        "household_id": household_id, "total": total, "offset": offset, "limit": limit,
        "items": [{
            "id": user.id, "email": user.email, "role": user.role.value,
            "active": user.active, "is_household_owner": user.id == household.owner_user_id,
        } for user in db.scalars(statement.order_by(User.id).offset(offset).limit(limit))],
    }


def _released(module: AppModule) -> bool:
    return any(platform.supported for platform in module.platforms.values())


def _restriction(module: AppModule, globally_enabled: bool = True) -> str | None:
    reasons = []
    if module.key == MODULE_ADMIN:
        reasons.append("The admin module cannot be disabled.")
    if not _released(module):
        reasons.append("This module is unavailable: not released on any platform.")
    if not globally_enabled:
        reasons.append("This module is disabled globally and cannot be enabled for a household.")
    return " ".join(reasons) or None


def global_module(module: AppModule, enabled: bool) -> dict:
    return {
        "key": module.key, "name": module.name, "description": module.description,
        "enabled": enabled, "can_enable": _released(module), "can_disable": module.key != MODULE_ADMIN,
        "restriction": _restriction(module),
        "platforms": {key: value.supported for key, value in module.platforms.items()},
    }


def list_global_modules(db: Session) -> list[dict]:
    flags = _global_flags(db)
    return [global_module(module, flags[module.key]) for module in AVAILABLE_MODULES]


def household_module(module: AppModule, enabled: bool, globally_enabled: bool) -> dict:
    return {
        "key": module.key, "name": module.name, "description": module.description,
        "enabled": enabled, "globally_enabled": globally_enabled,
        "effective_enabled": enabled and globally_enabled,
        "can_enable": globally_enabled and _released(module), "can_disable": module.key != MODULE_ADMIN,
        "restriction": _restriction(module, globally_enabled),
    }


def list_household_modules(db: Session, household_id: int) -> list[dict]:
    get_household_or_404(db, household_id)
    flags = _global_flags(db)
    stored = dict(db.execute(select(HouseholdModuleAccess.module_key, HouseholdModuleAccess.enabled).where(
        HouseholdModuleAccess.household_id == household_id,
    )).all())
    return [
        household_module(
            module,
            stored.get(module.key, household_module_default_enabled(module.key)),
            flags[module.key],
        )
        for module in AVAILABLE_MODULES
    ]


def lock_module_change(db: Session, module_key: str, household_id: int | None) -> None:
    # Authentication performs SELECTs only before this point. Like family-tree
    # transfer admission, explicitly begin the SQLite writer transaction before
    # reading source defaults; row locks alone cannot protect an absent row.
    connection = db.connection()
    if connection.dialect.name == "sqlite":
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
    else:
        # Serialize missing catalog rows too. All owner mutations take this lock
        # in the same order; existing catalog rows also serialize consumer edits.
        db.execute(select(Household.id).order_by(Household.id).with_for_update()).all()
        db.execute(select(Module.key).where(Module.key == module_key).with_for_update()).all()
    db.expire_all()


def change_module(db: Session, *, module_key: str, household_id: int | None,
                  enabled: bool, expected_enabled: bool) -> dict:
    module = _module(module_key)
    lock_module_change(db, module_key, household_id)
    if household_id is not None:
        get_household_or_404(db, household_id)
    flags = _global_flags(db)
    if household_id is None:
        previous = flags[module_key]
    else:
        stored = db.get(HouseholdModuleAccess, (household_id, module_key))
        previous = (
            stored.enabled
            if stored is not None
            else household_module_default_enabled(module_key)
        )
    if previous != expected_enabled:
        raise HTTPException(409, "Module state changed. Reload before trying again.")
    if not enabled and module_key == MODULE_ADMIN:
        raise HTTPException(400, "The admin module cannot be disabled.")
    if enabled and not _released(module):
        raise HTTPException(400, "This module is unavailable: not released on any platform.")
    if enabled and household_id is not None and not flags[module_key]:
        raise HTTPException(400, "This module is disabled globally and cannot be enabled for a household.")
    # Reuse canonical catalog/default/household rules; never touch user grants.
    service = ModuleService()
    if household_id is None:
        if module_key == MODULE_CALENDAR and enabled and not previous:
            from app.services.calendar.shutdown import shutdown_calendar

            shutdown_calendar(db, household_id=None, displays_only=True)
        service.ensure_catalog(db)
        db.get(Module, module_key).enabled = enabled
        db.flush()
        if module_key == MODULE_CALENDAR and previous and not enabled:
            from app.services.calendar.shutdown import shutdown_calendar

            shutdown_calendar(db, household_id=None)
        return global_module(module, enabled)
    if module_key == MODULE_CALENDAR and enabled and not previous:
        from app.services.calendar.shutdown import shutdown_calendar

        shutdown_calendar(
            db, household_id=household_id, displays_only=True
        )
    try:
        service.set_household_access(db, household_id=household_id, module_key=module_key, enabled=enabled)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return household_module(module, enabled, flags[module_key])


def payment_metrics(db: Session) -> dict:
    from datetime import UTC, datetime, timedelta
    from app.services.stripe_payments import configured

    today = datetime.now(UTC).date()
    start = today - timedelta(days=27)
    day = func.date(Household.created_at)
    signups = {str(date): n for date, n in db.execute(select(day, func.count()).where(
        Household.created_at >= start).group_by(day))}
    status = HouseholdEntitlement.status
    distribution = {key.value if key else "none": n for key,n in db.execute(
        select(status, func.count()).select_from(Household).outerjoin(
            HouseholdEntitlement, Household.id==HouseholdEntitlement.household_id
        ).group_by(func.coalesce(status,"NONE")))}
    return {
        "configured": configured(),
        "enabled": db.scalar(select(func.count()).select_from(PaymentSettings).where(PaymentSettings.enabled.is_(True))),
        "statuses": distribution,
        "weeks": [{"start": start+timedelta(days=i),
                   "count":sum(signups.get(str(start+timedelta(days=j)),0) for j in range(i,i+7))}
                  for i in range(0,28,7)]
    }
