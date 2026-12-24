from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import HouseholdModuleAccess, Module, User, UserModuleAccess
from app.models.enums import UserRole
from app.modules import (
    AVAILABLE_MODULES,
    DEFAULT_ROLE_MODULES,
    MODULE_ADMIN,
    MODULE_CALENDAR,
    AppModule,
)


HOUSEHOLD_OPT_IN_MODULES = frozenset(
    {MODULE_CALENDAR, "discovery-lab", "family-tree"}
)


def household_module_default_enabled(module_key: str) -> bool:
    """Return the authoritative state for an absent household access row."""
    return module_key not in HOUSEHOLD_OPT_IN_MODULES


class ModuleService:
    def ensure_catalog(self, session: Session) -> None:
        existing = set(session.scalars(select(Module.key)).all())
        for module in AVAILABLE_MODULES:
            if module.key in existing:
                continue
            session.add(
                Module(
                    key=module.key,
                    name=module.name,
                    description=module.description,
                    enabled=module.key != "family-tree",
                )
            )
        session.flush()

    def _effective(
        self, user, enabled_catalog_keys, household_overrides, user_overrides
    ):
        allowed_keys = (
            set(DEFAULT_ROLE_MODULES.get(user.role, ())) & enabled_catalog_keys
        )
        household_enabled_keys = set(enabled_catalog_keys)
        for key, enabled in household_overrides.items():
            if enabled and key in enabled_catalog_keys:
                allowed_keys.add(key)
            else:
                allowed_keys.discard(key)
                household_enabled_keys.discard(key)

        for key, override in user_overrides.items():
            if override.can_view and key in household_enabled_keys:
                allowed_keys.add(key)
            else:
                allowed_keys.discard(key)

        for module_key in HOUSEHOLD_OPT_IN_MODULES:
            if not household_overrides.get(
                module_key, household_module_default_enabled(module_key)
            ):
                allowed_keys.discard(module_key)

        # Genealogy also remains unavailable to child accounts after opt-in.
        if user.role == UserRole.CHILD:
            allowed_keys.discard("family-tree")
        return [
            (
                module,
                user_overrides[module.key].can_manage
                if module.key in user_overrides
                else True,
            )
            for module in AVAILABLE_MODULES
            if module.key in allowed_keys
        ]

    def grants_for_users(self, session: Session, household_id: int, users: list[User]):
        """Resolve view and manage together with a constant query count per household."""
        self.ensure_catalog(session)
        enabled = set(
            session.scalars(select(Module.key).where(Module.enabled.is_(True)))
        )
        household = dict(
            session.execute(
                select(
                    HouseholdModuleAccess.module_key, HouseholdModuleAccess.enabled
                ).where(HouseholdModuleAccess.household_id == household_id)
            ).all()
        )
        grants = {user.id: {} for user in users if user.household_id == household_id}
        for row in session.scalars(
            select(UserModuleAccess)
            .where(UserModuleAccess.user_id.in_(grants.keys()))
            .execution_options(populate_existing=True)
        ):
            grants[row.user_id][row.module_key] = row
        return [
            (user, self._effective(user, enabled, household, grants[user.id]))
            for user in users
            if user.id in grants
        ]

    def user_grants(self, session: Session, user: User) -> list[tuple[AppModule, bool]]:
        return self.grants_for_users(session, user.household_id, [user])[0][1]

    def list_effective_modules(self, session: Session, user: User) -> list[AppModule]:
        return [module for module, _ in self.user_grants(session, user)]

    def can_access_module(
        self, session: Session, user: User, module_key: str, *, manage: bool = False
    ) -> bool:
        return any(
            module.key == module_key and (not manage or can_manage)
            for module, can_manage in self.user_grants(session, user)
        )

    def can_access_module_read_only(
        self, session: Session, user: User, module_key: str, *, manage: bool = False
    ) -> bool:
        """Apply the normal effective grant rules without catalog initialization."""
        enabled = set(
            session.scalars(select(Module.key).where(Module.enabled.is_(True)))
        )
        household = dict(
            session.execute(
                select(
                    HouseholdModuleAccess.module_key,
                    HouseholdModuleAccess.enabled,
                ).where(HouseholdModuleAccess.household_id == user.household_id)
            ).all()
        )
        overrides = {
            row.module_key: row
            for row in session.scalars(
                select(UserModuleAccess).where(UserModuleAccess.user_id == user.id)
            )
        }
        return any(
            module.key == module_key and (not manage or can_manage)
            for module, can_manage in self._effective(
                user,
                enabled,
                household,
                overrides,
            )
        )

    def household_grants(self, session: Session, household_id: int):
        users = session.scalars(
            select(User).where(User.household_id == household_id).order_by(User.email)
        ).all()
        return self.grants_for_users(session, household_id, users)

    def list_household_user_access(
        self, session: Session, household_id: int
    ) -> list[tuple[User, list[AppModule]]]:
        return [
            (user, [module for module, _ in grants])
            for user, grants in self.household_grants(session, household_id)
        ]

    def list_household_access(
        self, session: Session, household_id: int
    ) -> list[tuple[AppModule, bool]]:
        self.ensure_catalog(session)
        globally_enabled = set(
            session.scalars(select(Module.key).where(Module.enabled.is_(True))).all()
        )
        overrides = {
            row.module_key: row.enabled
            for row in session.scalars(
                select(HouseholdModuleAccess).where(
                    HouseholdModuleAccess.household_id == household_id
                )
            ).all()
        }
        return [
            (
                module,
                module.key in globally_enabled
                and overrides.get(
                    module.key, household_module_default_enabled(module.key)
                ),
            )
            for module in AVAILABLE_MODULES
        ]

    def set_household_access(
        self,
        session: Session,
        *,
        household_id: int,
        module_key: str,
        enabled: bool,
    ) -> tuple[AppModule, bool]:
        self.ensure_catalog(session)
        module = next(
            (item for item in AVAILABLE_MODULES if item.key == module_key), None
        )
        if module is None:
            raise ValueError("Unknown module key.")
        if module_key == MODULE_ADMIN and not enabled:
            raise ValueError("The admin module cannot be disabled for a household.")
        globally_enabled = session.scalar(
            select(Module.enabled).where(Module.key == module_key)
        )
        if enabled and not globally_enabled:
            raise ValueError(
                "This module is disabled globally and cannot be enabled for a household."
            )
        access = session.get(
            HouseholdModuleAccess,
            {"household_id": household_id, "module_key": module_key},
        )
        previously_effective = bool(
            globally_enabled
            and (
                access.enabled
                if access is not None
                else household_module_default_enabled(module_key)
            )
        )
        if access is None:
            access = HouseholdModuleAccess(
                household_id=household_id,
                module_key=module_key,
                enabled=enabled,
            )
            session.add(access)
        else:
            access.enabled = enabled
        session.flush()
        if module_key == MODULE_CALENDAR and previously_effective and not enabled:
            from app.services.calendar.shutdown import shutdown_calendar

            shutdown_calendar(session, household_id=household_id)
        return module, bool(globally_enabled and enabled)

    def set_user_access(
        self,
        session: Session,
        target_user: User,
        module_key: str,
        can_view: bool,
        can_manage: bool = False,
    ) -> UserModuleAccess:
        self.ensure_catalog(session)
        if module_key not in {module.key for module in AVAILABLE_MODULES}:
            raise ValueError("Unknown module key.")
        if (
            module_key == MODULE_ADMIN
            and (not can_view or not can_manage)
            and self._is_last_admin_manager(session, target_user)
        ):
            raise ValueError(
                "Cannot remove admin module access from the last household admin."
            )
        previously_viewed = False
        previously_managed = False
        if module_key == MODULE_CALENDAR:
            previously_viewed = self.can_access_module(
                session, target_user, module_key, manage=False
            )
            previously_managed = self.can_access_module(
                session, target_user, module_key, manage=True
            )
        access = session.get(
            UserModuleAccess, {"user_id": target_user.id, "module_key": module_key}
        )
        if access is None:
            access = UserModuleAccess(
                user_id=target_user.id,
                module_key=module_key,
                can_view=can_view,
                can_manage=can_manage,
            )
            session.add(access)
        else:
            access.can_view = can_view
            access.can_manage = can_manage
        session.flush()
        if module_key == MODULE_CALENDAR:
            from app.services.calendar.shutdown import shutdown_calendar

            currently_viewed = self.can_access_module(
                session, target_user, module_key, manage=False
            )
            currently_managed = self.can_access_module(
                session, target_user, module_key, manage=True
            )
            if previously_viewed and not currently_viewed:
                shutdown_calendar(
                    session,
                    household_id=target_user.household_id,
                    user_id=target_user.id,
                )
            elif previously_managed and not currently_managed:
                shutdown_calendar(
                    session,
                    household_id=target_user.household_id,
                    user_id=target_user.id,
                    displays_only=True,
                )
        return access

    def _is_last_admin_manager(self, session: Session, target_user: User) -> bool:
        admin_users = session.scalars(
            select(User).where(
                User.household_id == target_user.household_id,
                User.role == UserRole.PARENT_ADMIN,
                User.active.is_(True),
            )
        ).all()
        admin_managers = [
            user
            for user in admin_users
            if self.can_access_module(session, user, MODULE_ADMIN, manage=True)
        ]
        return len(admin_managers) == 1 and admin_managers[0].id == target_user.id


def module_keys(modules: list[AppModule]) -> list[str]:
    return [module.key for module in modules]
