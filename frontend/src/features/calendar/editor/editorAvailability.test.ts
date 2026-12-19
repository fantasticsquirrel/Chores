import type { EventWrite } from "@family-manager/family-api";
import { describe, expect, it } from "vitest";

import { availabilityInputForEvent } from "./editorAvailability";
import { createInitialState, defaultRecurrence } from "./editorState";
import type { CalendarEditorContext } from "./types";

const context: CalendarEditorContext = {
  mode: "create",
  actor_kind: "parent",
  can_manage: true,
  timezone: "Europe/Berlin",
  week_start: "MO",
  time_format: "24h",
  members: [
    {
      id: "parent-alex",
      kind: "parent",
      display_name: "Alex",
      accent: "#123456",
      active_from: null,
      active_until: null,
      is_self: true,
      can_view: true,
      can_schedule: true,
    },
    {
      id: "child-jo",
      kind: "child",
      display_name: "Jo",
      accent: "#654321",
      active_from: null,
      active_until: null,
      is_self: false,
      can_view: true,
      can_schedule: true,
    },
  ],
  initial_date: "2026-12-19",
  preselected_member_ids: ["child-jo"],
};

function exactEvent(): EventWrite {
  return {
    title: "Afternoon practice",
    scope: "selected",
    time: {
      all_day: false,
      start: "2026-12-19T15:30",
      end: "2026-12-19T17:00",
      timezone: "Europe/Berlin",
      start_offset_choice: "later",
    },
    viewer_member_ids: ["child-jo"],
    participants: [
      { member_id: "child-jo", role: "required" },
      { member_id: "parent-alex", role: "driver" },
    ],
    guests: [],
    tags: [],
    busy_mode: "busy",
    recurrence: defaultRecurrence(),
    transport_legs: [
      {
        driver_member_id: "parent-alex",
        kind: "dropoff",
        start: "2026-12-19T15:00",
        end: "2026-12-19T15:20",
        timezone: "Europe/Berlin",
        resource_ids: ["car-1"],
      },
    ],
    resource_reservations: [
      {
        resource_id: "studio-1",
        start: "2026-12-19T16:00",
        end: "2026-12-19T16:30",
        timezone: "Europe/Berlin",
      },
    ],
    reminder_rules: [],
    screen_publication: { mode: "hidden" },
    source_links: [],
  };
}

describe("calendar editor exact availability", () => {
  it("keeps search preferences separate from the exact recurring candidate", () => {
    const state = {
      ...createInitialState(context),
      earliestTime: "06:00",
      latestTime: "22:00",
      searchStart: "2025-01-01",
    };
    const input = availabilityInputForEvent(state, context, exactEvent());

    expect(input.earliest_local_time).toBe("06:00");
    expect(input.proposed_candidate).toEqual({
      time: exactEvent().time,
      busy_mode: "busy",
      transport_legs: exactEvent().transport_legs,
      resource_reservations: exactEvent().resource_reservations,
    });
    expect(input.required_member_ids).toEqual(["child-jo"]);
    expect(input.driver_member_ids).toEqual(["parent-alex"]);
    expect(input.resource_ids).toEqual(["studio-1", "car-1"]);
    expect(input.window_start).toBe("2026-12-19");
    expect(input.window_end).toBe("2027-03-19");
  });

  it("scopes a child preview to personal time without family resources", () => {
    const state = createInitialState({ ...context, actor_kind: "child" });
    const input = availabilityInputForEvent(
      state,
      { ...context, actor_kind: "child" },
      exactEvent(),
      "child-jo",
    );

    expect(input.required_member_ids).toEqual(["child-jo"]);
    expect(input.optional_member_ids).toEqual([]);
    expect(input.driver_member_ids).toEqual([]);
    expect(input.resource_ids).toEqual([]);
    expect(input.proposed_candidate?.transport_legs).toEqual([]);
  });
});
