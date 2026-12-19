import { describe, expect, it } from "vitest";
import { isFamilyModuleSupportedOnPlatform } from "@family-manager/family-api/modules";
const treeSupported = isFamilyModuleSupportedOnPlatform(
  "family-tree",
  "mobile",
);

import {
  canAccessMobileModule,
  familyModules,
  getMobileModule,
  MOBILE_MODULE_REGISTRATION,
} from "./registry";

describe("mobile family module registry", () => {
  it("documents the currently supported mobile modules", () => {
    expect(familyModules.map((module) => module.key)).toEqual([
      "chores",
      "homeschool",
      "recipes",
      "admin",
      "calendar",
      ...(treeSupported ? ["family-tree"] : []),
      "discovery-lab",
    ]);
  });

  it("keeps admin mobile navigation limited to parent admins", () => {
    const adminModule = familyModules.find((module) => module.key === "admin");

    expect(adminModule?.roles).toEqual(["PARENT_ADMIN"]);
  });

  it("derives mobile destinations and labels from the canonical manifest", () => {
    expect(getMobileModule("homeschool")).toMatchObject({
      destination: "homeschool",
      label: "School",
      navigation: true,
    });
    expect(MOBILE_MODULE_REGISTRATION.dashboardCards).toEqual([
      "calendar",
      "chores",
      "homeschool",
      "recipes",
      ...(treeSupported ? ["family-tree"] : []),
    ]);
    expect(canAccessMobileModule([{ key: "chores" }], "chores")).toBe(true);
    expect(canAccessMobileModule([], "chores")).toBe(false);
    expect(canAccessMobileModule([{ key: "calendar" }], "calendar")).toBe(true);
  });
});
