import { describe, expect, it } from "vitest";

import type { FamilyModuleKey } from "@family-manager/family-api/modules";
import type { FamilyModule } from "../api/models";
import {
  buildNavigationLayout,
  isMoreSelected,
  navigationDestinations,
  resolveActiveTab,
} from "./tabs";

const modules = (...keys: FamilyModuleKey[]): FamilyModule[] =>
  keys.map((key) => ({
    description: key,
    key,
    name: key,
  }));

describe("buildNavigationLayout", () => {
  it("makes Discovery Lab reachable for a child without Chores and hides it after revocation", () => {
    expect(
      navigationDestinations(
        buildNavigationLayout("CHILD", modules("discovery-lab")),
      ),
    ).toEqual(["discovery-lab", "account"]);
    expect(
      navigationDestinations(
        buildNavigationLayout("CHILD", modules("chores", "discovery-lab")),
      ),
    ).toContain("discovery-lab");
    expect(
      navigationDestinations(
        buildNavigationLayout("PARENT", modules("discovery-lab")),
      ),
    ).toContain("discovery-lab");
    expect(
      navigationDestinations(buildNavigationLayout("CHILD", [])),
    ).not.toContain("discovery-lab");
  });
  it("keeps Calendar and the inbox reachable for both roles when Chores is off", () => {
    const child = navigationDestinations(
      buildNavigationLayout("CHILD", modules("calendar")),
    );
    const parent = navigationDestinations(
      buildNavigationLayout("PARENT", modules("calendar")),
    );

    expect(child).toContain("calendar");
    expect(child).toContain("notifications");
    expect(child).not.toContain("today");
    expect(parent).toContain("calendar");
    expect(parent).toContain("notifications");
  });
  it("gives children Today, allowance history, and Account", () => {
    const layout = buildNavigationLayout(
      "CHILD",
      modules("chores", "homeschool", "admin"),
    );

    expect(layout).toEqual({
      primary: [
        { key: "today", label: "Today" },
        { key: "money", label: "My Money" },
        { key: "account", label: "Account" },
        { key: "more", label: "More" },
      ],
      overflow: [{ key: "notifications", label: "Notifications" }],
    });
    expect(navigationDestinations(layout)).toEqual([
      "today",
      "money",
      "account",
      "notifications",
    ]);
  });

  it("keeps revoked child module access out of navigation", () => {
    expect(buildNavigationLayout("CHILD", [])).toEqual({
      primary: [{ key: "account", label: "Account" }],
      overflow: [],
    });
  });

  it("keeps Children primary when chores is the only enabled work module", () => {
    expect(buildNavigationLayout("PARENT", modules("chores"))).toEqual({
      primary: [
        { key: "home", label: "Home" },
        { key: "chores", label: "Chores" },
        { key: "children", label: "Children" },
        { key: "more", label: "More" },
      ],
      overflow: [
        { key: "review", label: "Review" },
        { key: "money", label: "Money" },
        { key: "notifications", label: "Notifications" },
        { key: "account", label: "Account" },
      ],
    });
  });

  it("moves secondary destinations into More when School is enabled", () => {
    expect(
      buildNavigationLayout("PARENT", modules("chores", "homeschool")),
    ).toEqual({
      primary: [
        { key: "home", label: "Home" },
        { key: "chores", label: "Chores" },
        { key: "homeschool", label: "School" },
        { key: "more", label: "More" },
      ],
      overflow: [
        { key: "children", label: "Children" },
        { key: "review", label: "Review" },
        { key: "money", label: "Money" },
        { key: "notifications", label: "Notifications" },
        { key: "account", label: "Account" },
      ],
    });
  });

  it("adds Admin only for parent admins with admin module access", () => {
    const parent = buildNavigationLayout("PARENT", modules("chores", "admin"));
    const adminWithoutAccess = buildNavigationLayout(
      "PARENT_ADMIN",
      modules("chores"),
    );
    const admin = buildNavigationLayout(
      "PARENT_ADMIN",
      modules("chores", "admin"),
    );

    expect(navigationDestinations(parent)).not.toContain("admin");
    expect(navigationDestinations(adminWithoutAccess)).not.toContain("admin");
    expect(admin.overflow).toContainEqual({ key: "admin", label: "Admin" });
  });

  it("keeps More selected while an overflow destination is active", () => {
    const layout = buildNavigationLayout(
      "PARENT_ADMIN",
      modules("chores", "homeschool", "admin"),
    );

    expect(isMoreSelected(layout, "children")).toBe(true);
    expect(isMoreSelected(layout, "admin")).toBe(true);
    expect(isMoreSelected(layout, "home")).toBe(false);
  });

  it("preserves a valid destination and falls back after module access changes", () => {
    const fullLayout = buildNavigationLayout(
      "PARENT_ADMIN",
      modules("chores", "homeschool", "admin"),
    );
    const reducedLayout = buildNavigationLayout("PARENT", modules("chores"));

    expect(resolveActiveTab(fullLayout, "admin", "PARENT_ADMIN")).toBe("admin");
    expect(resolveActiveTab(reducedLayout, "admin", "PARENT")).toBe("home");
  });
});
