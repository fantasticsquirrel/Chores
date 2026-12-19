import type { CalendarMember, FamilyModule } from "@family-manager/family-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "../../../api";
import { loadSourceCatalogs } from "./catalogSources";
import type { CalendarEditorContext } from "./types";

const members: CalendarMember[] = [
  {
    id: "opaque-child-a",
    kind: "child",
    display_name: "Same name",
    accent: "#123456",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "opaque-child-b",
    kind: "child",
    display_name: "Same name",
    accent: "#654321",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

const context: CalendarEditorContext = {
  mode: "create",
  actor_kind: "parent",
  can_manage: true,
  timezone: "UTC",
  week_start: "MO",
  time_format: "24h",
  members,
  initial_date: "2026-12-19",
  preselected_member_ids: [],
};

afterEach(() => vi.restoreAllMocks());

describe("Calendar source catalog identity", () => {
  it("loads Discovery by selected opaque members without Chores or label lookup", async () => {
    const request = vi
      .spyOn(apiClient, "calendarSourceOptions")
      .mockResolvedValue({
        kind: "discovery_activity",
        options: [
          {
            kind: "discovery_activity",
            source_id: "shared-activity",
            title: "Shared activity",
          },
        ],
      });
    const listChildren = vi.spyOn(apiClient, "listChildren");
    const discoveryChildren = vi.spyOn(apiClient, "listDiscoveryChildren");
    const discoveryExplorations = vi.spyOn(
      apiClient,
      "listDiscoveryExplorations",
    );
    const modules = new Map<string, FamilyModule>([
      [
        "discovery-lab",
        {
          key: "discovery-lab",
          name: "Discovery Lab",
          description: "",
          can_manage: false,
        },
      ],
    ]);

    const result = await loadSourceCatalogs(
      { householdId: 7, userId: 9, modules },
      context,
      ["opaque-child-a", "opaque-child-b"],
    );

    expect(request).toHaveBeenCalledWith({
      kind: "discovery_activity",
      selected_child_member_ids: ["opaque-child-a", "opaque-child-b"],
    });
    expect(result).toEqual({
      options: [
        {
          kind: "discovery_activity",
          id: "shared-activity",
          label: "Shared activity",
        },
      ],
      failures: [],
    });
    expect(listChildren).not.toHaveBeenCalled();
    expect(discoveryChildren).not.toHaveBeenCalled();
    expect(discoveryExplorations).not.toHaveBeenCalled();
  });
});
