import { describe, expect, it } from "vitest";

import type {
  CalendarDisplayFeed,
  CalendarDisplayPolicy,
  CalendarPublicDisplayPolicy,
} from "./calendar-display";

const managementPolicy: CalendarDisplayPolicy = {
  preset: "today",
  orientation: "landscape",
  font_scale: "large",
  member_ids: ["member-private"],
  layers: ["events"],
  theme: "day",
  sleep_schedule: {
    enabled: false,
    start: "22:00",
    end: "06:00",
    timezone: "UTC",
  },
  rotate_presets: ["week"],
  chime: false,
};

const publicPolicy: CalendarPublicDisplayPolicy = {
  preset: managementPolicy.preset,
  orientation: managementPolicy.orientation,
  font_scale: managementPolicy.font_scale,
  layers: managementPolicy.layers,
  theme: managementPolicy.theme,
  sleep_schedule: managementPolicy.sleep_schedule,
  rotate_presets: managementPolicy.rotate_presets,
  chime: managementPolicy.chime,
};

const pairedFeed: CalendarDisplayFeed = {
  generated_at: "2026-12-18T10:30:00Z",
  valid_until: "2026-12-18T10:35:00Z",
  credential_expires_at: "2027-01-18T10:30:00Z",
  household_date: "2026-12-18",
  timezone: "UTC",
  preset: "today",
  policy: publicPolicy,
  policy_version: 4,
  items: [],
};

describe("Calendar paired-display contracts", () => {
  it("constructs the real paired wire policy without a member-list field", () => {
    expect(pairedFeed.policy).toEqual(publicPolicy);
    expect("member_ids" in pairedFeed.policy).toBe(false);
    expect(managementPolicy.member_ids).toEqual(["member-private"]);
  });
});
