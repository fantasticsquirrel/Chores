import { describe, expect, it } from "vitest";

import { FAMILY_MODULE_DEFINITIONS } from "./modules";

describe("calendar module contract", () => {
  it("registers Calendar for every role on web and mobile", () => {
    expect(
      FAMILY_MODULE_DEFINITIONS.find(({ key }) => key === "calendar"),
    ).toEqual({
      key: "calendar",
      name: "Calendar",
      description:
        "Shared family schedules, personal plans, requests, reminders, and displays.",
      label: "Calendar",
      path: "/calendar",
      roles: ["PARENT_ADMIN", "PARENT", "CHILD"],
      platforms: ["web", "mobile"],
      labels: { web: "Calendar", mobile: "Calendar" },
      defaultGrants: { PARENT_ADMIN: true, PARENT: true, CHILD: true },
      platformDefinitions: {
        web: {
          supported: true,
          destination: "/calendar",
          roles: ["PARENT_ADMIN", "PARENT", "CHILD"],
          navigation: true,
          dashboard: true,
        },
        mobile: {
          supported: true,
          destination: "calendar",
          roles: ["PARENT_ADMIN", "PARENT", "CHILD"],
          navigation: true,
          dashboard: true,
        },
      },
    });
  });
});
