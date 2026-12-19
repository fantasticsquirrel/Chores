import type { CalendarDisplayFeed } from "@family-manager/family-api";
import { describe, expect, it } from "vitest";

import { itemsOnDate, remainingItemsOnDate, zonedClock } from "./displayTime";

function feed(): CalendarDisplayFeed {
  return {
    generated_at: "2026-03-08T08:30:00Z",
    valid_until: "2026-03-08T08:35:00Z",
    credential_expires_at: "2026-04-08T08:30:00Z",
    household_date: "2026-03-08",
    timezone: "America/Chicago",
    preset: "today",
    policy_version: 1,
    policy: {
      preset: "today",
      orientation: "auto",
      font_scale: "normal",
      layers: ["events"],
      theme: "day",
      sleep_schedule: {
        enabled: false,
        start: "22:00",
        end: "06:00",
        timezone: "America/Chicago",
      },
      rotate_presets: [],
      chime: false,
    },
    items: [
      {
        id: "past",
        original_occurrence_key: "past",
        start: "2026-03-08T01:30",
        end: "2026-03-08T03:00",
        all_day: false,
        safe_label: "Past",
        member_accents: [],
      },
      {
        id: "exclusive-end",
        original_occurrence_key: "exclusive-end",
        start: "2026-03-08T03:00",
        end: "2026-03-08T03:30",
        all_day: false,
        safe_label: "Ends now",
        member_accents: [],
      },
      {
        id: "active",
        original_occurrence_key: "active",
        start: "2026-03-08T03:15",
        end: "2026-03-08T04:00",
        all_day: false,
        safe_label: "Active",
        member_accents: [],
      },
      {
        id: "all-day",
        original_occurrence_key: "all-day",
        start: "2026-03-08",
        end: "2026-03-09",
        all_day: true,
        safe_label: "All day",
        member_accents: [],
      },
      {
        id: "tomorrow",
        original_occurrence_key: "tomorrow",
        start: "2026-03-09T08:00",
        end: "2026-03-09T09:00",
        all_day: false,
        safe_label: "Tomorrow",
        member_accents: [],
      },
    ],
  };
}

describe("paired display time selection", () => {
  it("uses the household DST clock and removes only finished Today items", () => {
    const value = feed();
    const clock = zonedClock(new Date("2026-03-08T08:30:00Z"), value.timezone);

    expect(clock.dateTime).toBe("2026-03-08T03:30:00");
    expect(
      remainingItemsOnDate(value, value.household_date, clock).map(
        (item) => item.id,
      ),
    ).toEqual(["all-day", "active"]);
    expect(
      itemsOnDate(value, value.household_date).map((item) => item.id),
    ).toEqual(["all-day", "past", "exclusive-end", "active"]);
  });
});
