import type { CalendarMember } from "@family-manager/family-api/models";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "../../../api/client";
import { draftFromSeed } from "./editorState";
import { choreOptions, discoveryOptions } from "./editorCatalogs";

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

function selectedDraft() {
  return draftFromSeed(
    {
      date: "2026-12-19",
      memberIds: ["opaque-child-a", "opaque-child-b"],
    },
    "UTC",
    members,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("native Calendar source catalog identity", () => {
  it("loads Discovery from opaque members without name or numeric-child APIs", async () => {
    const request = vi
      .spyOn(apiClient, "calendarSourceOptions")
      .mockResolvedValue({
        kind: "discovery_activity",
        options: [
          {
            kind: "discovery_activity",
            source_id: "common",
            title: "Common activity",
          },
        ],
      });
    const children = vi.spyOn(apiClient, "listDiscoveryChildren");
    const explorations = vi.spyOn(apiClient, "listDiscoveryExplorations");

    const result = await discoveryOptions(selectedDraft(), members);

    expect(request).toHaveBeenCalledWith({
      kind: "discovery_activity",
      selected_child_member_ids: ["opaque-child-a", "opaque-child-b"],
    });
    expect(result).toEqual([
      {
        kind: "discovery_activity",
        sourceId: "common",
        label: "Common activity",
      },
    ]);
    expect(children).not.toHaveBeenCalled();
    expect(explorations).not.toHaveBeenCalled();
  });

  it("retains the native date-layer eligibility intersection for Chores", async () => {
    vi.spyOn(apiClient, "calendarSourceOptions").mockResolvedValue({
      kind: "chore_reservation",
      options: [
        {
          kind: "chore_reservation",
          source_id: "12",
          title: "Eligible today",
        },
        {
          kind: "chore_reservation",
          source_id: "13",
          title: "Not due today",
        },
      ],
    });
    const layers = vi.spyOn(apiClient, "calendarLayers").mockResolvedValue({
      items: [
        {
          id: "chore:12:2026-12-19",
          layer: "chores",
          date: "2026-12-19",
          end_date_exclusive: "2026-12-20",
          title: "Eligible today",
          member_ids: ["opaque-child-a", "opaque-child-b"],
          status: "eligible",
          informational: true,
        },
      ],
      source_summaries: [{ layer: "chores", status: "complete", count: 1 }],
      next_cursor: null,
    });

    const result = await choreOptions(selectedDraft(), members);

    expect(result).toEqual([
      {
        kind: "chore_reservation",
        sourceId: "12",
        label: "Eligible today",
      },
    ]);
    expect(layers).toHaveBeenCalledWith(
      expect.objectContaining({
        start: "2026-12-19",
        end: "2026-12-20",
        member_ids: ["opaque-child-a", "opaque-child-b"],
      }),
    );
  });
});
