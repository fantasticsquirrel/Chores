import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";

import { apiClient } from "../api";

beforeEach(() => {
  vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
    user: {
      id: 1,
      household_id: 1,
      email: "parent@example.com",
      role: "PARENT",
      is_household_owner: false,
      child_id: null,
    },
    csrf_token: null,
  });
  vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
    modules: [
      {
        key: "chores",
        name: "Chores",
        description: "",
        can_manage: true,
      },
      {
        key: "homeschool",
        name: "Homeschool",
        description: "",
        can_manage: true,
      },
      {
        key: "recipes",
        name: "Recipes",
        description: "",
        can_manage: true,
      },
      { key: "admin", name: "Admin", description: "", can_manage: true },
    ],
  });
});
