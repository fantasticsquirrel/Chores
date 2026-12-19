import { render, screen } from "@testing-library/react";

import type { HouseholdModuleAccess } from "../../../api";
import { HouseholdModulesPanel } from "./HouseholdModulesPanel";

const modules: HouseholdModuleAccess[] = [
  {
    key: "calendar",
    name: "Calendar",
    description: "Family scheduling",
    enabled: false,
    can_manage: true,
    can_disable: true,
  },
  {
    key: "homeschool",
    name: "Homeschool",
    description: "School records",
    enabled: false,
    can_manage: false,
    can_disable: true,
  },
  {
    key: "admin",
    name: "Admin",
    description: "Household administration",
    enabled: true,
    can_manage: true,
    can_disable: false,
  },
];

describe("HouseholdModulesPanel", () => {
  it("distinguishes platform-owner-only Calendar activation from required Admin", () => {
    render(
      <HouseholdModulesPanel
        actionError={null}
        actionMessage={null}
        error={null}
        loading={false}
        modules={modules}
        onRetry={vi.fn()}
        onToggle={vi.fn()}
        pendingKey={null}
      />,
    );

    expect(
      screen.getByRole("switch", { name: "Calendar household module" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("switch", { name: "Calendar household module" }),
    ).toHaveAccessibleDescription(
      "Only the platform owner can enable Calendar during the pilot.",
    );
    expect(
      screen.getByText(
        "Only the platform owner can enable Calendar during the pilot.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Homeschool household module" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("switch", { name: "Homeschool household module" }),
    ).not.toHaveAccessibleDescription();
    expect(
      screen.getByText(
        "Required for household administration; it cannot be disabled.",
      ),
    ).toBeInTheDocument();
  });
});
