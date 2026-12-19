import {
  getFamilyModulesForPlatform,
  type FamilyModuleKey,
} from "@family-manager/family-api/modules";
import type { ModulePlatformRegistration } from "@family-manager/family-api/module-manifest-validator";

export type { FamilyModuleKey } from "@family-manager/family-api/modules";

export const familyModules: Array<{
  key: FamilyModuleKey;
  label: string;
  description: string;
  roles: string[];
  destination: string;
  navigation: boolean;
  dashboard: boolean;
}> = getFamilyModulesForPlatform("mobile").map((module) => ({
  key: module.key,
  label: module.labels.mobile,
  description: module.description,
  roles: module.platformDefinitions.mobile.roles,
  destination: module.platformDefinitions.mobile.destination ?? "",
  navigation: module.platformDefinitions.mobile.navigation,
  dashboard: module.platformDefinitions.mobile.dashboard,
}));

const MOBILE_NAVIGATION_MODULE_KEYS = [
  "calendar",
  "chores",
  "homeschool",
  "recipes",
  "family-tree",
  "discovery-lab",
  "admin",
] as const satisfies ReadonlyArray<FamilyModuleKey>;

export const mobileModuleNavigationItems = MOBILE_NAVIGATION_MODULE_KEYS.filter(
  (moduleKey) =>
    familyModules.some(
      (module) => module.key === moduleKey && module.navigation,
    ),
).map((moduleKey) => getMobileModule(moduleKey));
const treeSupported = familyModules.some(
  (module) => module.key === "family-tree",
);

export const MOBILE_MODULE_REGISTRATION: ModulePlatformRegistration = {
  routes: [
    { moduleKey: "calendar", destination: "calendar" },
    { moduleKey: "discovery-lab", destination: "discovery-lab" },
    { moduleKey: "chores", destination: "chores" },
    { moduleKey: "chores", destination: "review" },
    { moduleKey: "chores", destination: "money" },
    { moduleKey: "chores", destination: "today" },
    { moduleKey: "chores", destination: "children" },
    { moduleKey: "chores", destination: "notifications" },
    { moduleKey: "homeschool", destination: "homeschool" },
    { moduleKey: "recipes", destination: "recipes" },
    { moduleKey: "admin", destination: "admin" },
    ...(treeSupported
      ? [{ moduleKey: "family-tree", destination: "family-tree" }]
      : []),
  ],
  navigation: mobileModuleNavigationItems.map(({ key, destination }) => ({
    moduleKey: key,
    destination,
  })),
  guards: [
    "calendar",
    "discovery-lab",
    "chores",
    "homeschool",
    "recipes",
    "admin",
    ...(treeSupported ? ["family-tree"] : []),
  ],
  dashboardCards: [
    "calendar",
    "chores",
    "homeschool",
    "recipes",
    ...(treeSupported &&
    familyModules.some((m) => m.key === "family-tree" && m.dashboard)
      ? ["family-tree"]
      : []),
  ],
};

export function getMobileModule(moduleKey: FamilyModuleKey) {
  const module = familyModules.find((candidate) => candidate.key === moduleKey);
  if (module === undefined) {
    throw new Error(`Mobile module ${moduleKey} is not registered.`);
  }
  return module;
}

export function hasMobileModuleGuard(moduleKey: FamilyModuleKey): boolean {
  return MOBILE_MODULE_REGISTRATION.guards.includes(moduleKey);
}

export function hasMobileDashboardCard(moduleKey: FamilyModuleKey): boolean {
  return MOBILE_MODULE_REGISTRATION.dashboardCards.includes(moduleKey);
}

export function canAccessMobileModule(
  modules: ReadonlyArray<{ key: string }>,
  moduleKey: FamilyModuleKey,
): boolean {
  return (
    hasMobileModuleGuard(moduleKey) &&
    modules.some((module) => module.key === moduleKey)
  );
}
