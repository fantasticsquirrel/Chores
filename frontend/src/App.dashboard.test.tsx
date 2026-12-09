import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import type { ParentToday } from "@family-manager/family-api/models";

import App from "./App";
import { apiClient } from "./api";

function today(sections: ParentToday["sections"]): ParentToday {
  return {
    date: "2026-12-09",
    timezone: "America/New_York",
    next_day_at: "2099-12-10T05:00:00Z",
    sections,
    household: { active_children: 1, total_owed_cents: 875 },
  };
}

describe("Parent dashboard route", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the aggregate in the authenticated shell without legacy dashboard fan-out", async () => {
    const request = vi.spyOn(apiClient, "getParentToday").mockResolvedValue(
      today({
        approvals: {
          status: "ok",
          count: 1,
          samples: [
            {
              id: 8,
              label: "Maya submitted a chore",
              child_id: 1,
              count: 1,
            },
          ],
        },
        due: {
          status: "ok",
          count: 1,
          samples: [{ id: 1, label: "Maya", child_id: 1, count: 1 }],
        },
      }),
    );
    const listChildren = vi.spyOn(apiClient, "listChildren");
    const listSubmissions = vi.spyOn(apiClient, "listSubmissions");
    const listBalances = vi.spyOn(apiClient, "listChildBalances");
    const listEligible = vi.spyOn(apiClient, "listEligibleChores");

    render(
      <MemoryRouter initialEntries={["/parent/dashboard"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Maya submitted a chore")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Review approvals" }),
    ).toHaveAttribute("href", "/board");
    expect(
      screen.getByRole("link", { name: "Manage Maya’s chores" }),
    ).toHaveAttribute(
      "href",
      "/parent/chores?childId=1&date=2026-12-09",
    );
    expect(screen.getByRole("link", { name: "Today" })).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Money & History" }),
    ).toBeVisible();
    expect(request).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(listChildren).not.toHaveBeenCalled();
    expect(listSubmissions).not.toHaveBeenCalled();
    expect(listBalances).not.toHaveBeenCalled();
    expect(listEligible).not.toHaveBeenCalled();
  });

  it("keeps non-chore dashboard destinations and still loads a mixed inbox", async () => {
    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "family-tree",
          name: "Family Tree",
          description: "",
          can_manage: true,
        },
        {
          key: "recipes",
          name: "Recipes",
          description: "",
          can_manage: true,
        },
      ],
    });
    const request = vi.spyOn(apiClient, "getParentToday").mockResolvedValue(
      today({
        inbox: {
          status: "ok",
          count: 1,
          samples: [
            {
              id: 18,
              label: "Recipe reminder",
              child_id: null,
              count: 1,
            },
          ],
        },
      }),
    );
    vi.spyOn(apiClient, "getFamilyTreeCollection").mockResolvedValue({
      state: "uninitialized",
      collection_id: null,
      title: "Family Tree",
      graph_revision: 0,
      default_focus_person_id: null,
      active_people_count: 0,
      archived_people_count: 0,
      capabilities: {
        can_manage: true,
        can_export: false,
        can_purge: false,
      },
    });

    render(
      <MemoryRouter initialEntries={["/parent/dashboard"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Recipe reminder")).toBeVisible();
    expect(
      await screen.findByRole("link", { name: "Start Family Tree" }),
    ).toHaveAttribute("href", "/family-tree");
    expect(screen.getByRole("link", { name: "Open Cookbook" })).toHaveAttribute(
      "href",
      "/recipes",
    );
    expect(
      screen.queryByRole("link", { name: "Money & History" }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  });
});
