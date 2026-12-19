import type { FamilyModule, UserRole } from "../api/models";
import { familyModules, getMobileModule } from "../modules/registry";
import { isParentRole } from "../utils/format";
import type {
  AppTab,
  NavigationItem,
  NavigationLayout,
  PrimaryNavigationItem,
} from "./types";

export function defaultTabForRole(role: UserRole): AppTab {
  return isParentRole(role) ? "home" : "today";
}

export function hasModule(modules: FamilyModule[], key: string): boolean {
  return modules.some((module) => module.key === key);
}

export function buildNavigationLayout(
  role: UserRole,
  modules: FamilyModule[],
): NavigationLayout {
  if (!isParentRole(role)) {
    const calendarEnabled = hasModule(modules, "calendar");
    const choresEnabled = hasModule(modules, "chores");
    const discovery: NavigationItem[] = hasModule(modules, "discovery-lab")
      ? [
          {
            key: "discovery-lab",
            label: getMobileModule("discovery-lab").label,
          },
        ]
      : [];
    if (!choresEnabled) {
      if (!calendarEnabled) {
        return {
          primary: [...discovery, { key: "account", label: "Account" }],
          overflow: [],
        };
      }
      const overflow = calendarEnabled
        ? [...discovery, { key: "notifications", label: "Notifications" } as NavigationItem]
        : discovery;
      return {
        primary: [
          { key: "calendar", label: getMobileModule("calendar").label },
          { key: "account", label: "Account" },
          ...(overflow.length > 0 ? [{ key: "more", label: "More" } as const] : []),
        ],
        overflow,
      };
    }
    return {
      primary: [
        ...(calendarEnabled
          ? [{ key: "calendar", label: getMobileModule("calendar").label } as NavigationItem]
          : []),
        { key: "today", label: "Today" },
        { key: "money", label: "My Money" },
        { key: "account", label: "Account" },
        { key: "more", label: "More" },
      ],
      overflow: [
        ...discovery,
        { key: "notifications", label: "Notifications" },
      ],
    };
  }

  const choresEnabled = hasModule(modules, "chores");
  const homeschoolEnabled = hasModule(modules, "homeschool");
  const calendarEnabled = hasModule(modules, "calendar");
  const primary: PrimaryNavigationItem[] = [{ key: "home", label: "Home" }];
  const overflow: NavigationItem[] = [];

  if (calendarEnabled) {
    primary.push({ key: "calendar", label: getMobileModule("calendar").label });
  }

  if (choresEnabled) {
    primary.push({ key: "chores", label: getMobileModule("chores").label });
  }

  if (homeschoolEnabled) {
    primary.push({
      key: "homeschool",
      label: getMobileModule("homeschool").label,
    });
    if (choresEnabled) overflow.push({ key: "children", label: "Children" });
  } else if (choresEnabled) {
    primary.push({ key: "children", label: "Children" });
  }

  if (choresEnabled) {
    overflow.push({ key: "review", label: "Review" });
    overflow.push({ key: "money", label: "Money" });
  }

  if (choresEnabled || calendarEnabled) {
    overflow.push({ key: "notifications", label: "Notifications" });
  }

  if (hasModule(modules, "recipes")) {
    overflow.push({ key: "recipes", label: getMobileModule("recipes").label });
  }

  if (hasModule(modules, "discovery-lab")) {
    overflow.push({
      key: "discovery-lab",
      label: getMobileModule("discovery-lab").label,
    });
  }

  const tree = familyModules.find((module) => module.key === "family-tree");
  if (
    tree?.navigation &&
    tree.roles.includes(role) &&
    hasModule(modules, "family-tree")
  ) {
    overflow.push({ key: "family-tree", label: tree.label });
  }

  if (role === "PARENT_ADMIN" && hasModule(modules, "admin")) {
    overflow.push({ key: "admin", label: getMobileModule("admin").label });
  }
  overflow.push({ key: "account", label: "Account" });

  if (overflow.length > 0) {
    primary.push({ key: "more", label: "More" });
  }

  return { overflow, primary };
}

export function navigationDestinations(layout: NavigationLayout): AppTab[] {
  return [
    ...layout.primary.flatMap((item) =>
      item.key === "more" ? [] : [item.key],
    ),
    ...layout.overflow.map((item) => item.key),
  ];
}

export function isMoreSelected(
  layout: NavigationLayout,
  activeTab: AppTab,
): boolean {
  return layout.overflow.some((item) => item.key === activeTab);
}

export function resolveActiveTab(
  layout: NavigationLayout,
  activeTab: AppTab,
  role: UserRole,
): AppTab {
  const destinations = navigationDestinations(layout);
  if (destinations.includes(activeTab)) {
    return activeTab;
  }
  const preferred = defaultTabForRole(role);
  return destinations.includes(preferred)
    ? preferred
    : (destinations[0] ?? preferred);
}
