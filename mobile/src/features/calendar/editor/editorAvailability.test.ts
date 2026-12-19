import type { EventWrite } from "@family-manager/family-api/models";
import { describe, expect, it } from "vitest";

import { availabilityRequestForEvent } from "./editorAvailability";
import { defaultRecurrence, draftFromSeed } from "./editorState";

const draft = draftFromSeed(
  {
    date: "2026-12-19",
    startLocal: "2026-12-19T15:30",
    endLocal: "2026-12-19T17:00",
    memberIds: ["child-jo"],
  },
  "Europe/Berlin",
  [],
);

const event: EventWrite = {
  title: "Practice",
  scope: "selected",
  time: {
    all_day: false,
    start: "2026-12-19T15:30",
    end: "2026-12-19T17:00",
    timezone: "Europe/Berlin",
  },
  viewer_member_ids: ["child-jo"],
  participants: [
    { member_id: "child-jo", role: "required" },
    { member_id: "parent-alex", role: "driver" },
  ],
  guests: [],
  tags: [],
  busy_mode: "busy",
  recurrence: defaultRecurrence("2026-12-19"),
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

describe("native editor exact availability", () => {
  it("checks the afternoon event, leg-only driver, resources and recurrence", () => {
    const input = availabilityRequestForEvent(draft, event);
    expect(input.earliest_local_time).toBe("06:00");
    expect(input.required_member_ids).toEqual(["child-jo"]);
    expect(input.driver_member_ids).toEqual(["parent-alex"]);
    expect(input.resource_ids).toEqual(["studio-1", "car-1"]);
    expect(input.proposed_candidate).toEqual({
      time: event.time,
      busy_mode: "busy",
      transport_legs: event.transport_legs,
      resource_reservations: event.resource_reservations,
    });
    expect(input.window_end).toBe("2027-03-19");
  });
});
