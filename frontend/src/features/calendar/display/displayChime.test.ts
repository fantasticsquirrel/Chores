import type { CalendarDisplayFeedItem } from "@family-manager/family-api";
import { describe, expect, it } from "vitest";

import { dueDisplayChimes } from "./displayChime";

function item(
  overrides: Partial<CalendarDisplayFeedItem> = {},
): CalendarDisplayFeedItem {
  return {
    id: "opaque-event",
    original_occurrence_key: "opaque-occurrence",
    start: "2026-07-01T10:30",
    end: "2026-07-01T11:00",
    all_day: false,
    safe_label: "Published plan",
    member_accents: [],
    ...overrides,
  };
}

describe("display chime schedule", () => {
  it("uses the approved display timezone and returns only the exact five-minute occurrence", () => {
    expect(
      dueDisplayChimes(
        [item()],
        "Europe/Berlin",
        new Date("2026-07-01T08:25:00Z"),
      ),
    ).toEqual(["opaque-event\u0000opaque-occurrence\u00002026-07-01T10:30"]);
    expect(
      dueDisplayChimes(
        [item()],
        "Europe/Berlin",
        new Date("2026-07-01T08:26:00Z"),
      ),
    ).toEqual([]);
  });

  it("excludes all-day and missing display-safe occurrences", () => {
    expect(
      dueDisplayChimes(
        [
          item({ all_day: true, start: "2026-07-01", end: "2026-07-02" }),
          item({ id: "redacted", safe_label: "" }),
        ],
        "Europe/Berlin",
        new Date("2026-07-01T08:25:00Z"),
      ),
    ).toEqual([]);
  });
});
