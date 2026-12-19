import type { CalendarDisplayFeedItem } from "@family-manager/family-api/models/calendar";
import { describe, expect, it } from "vitest";

import { dueDisplayChimes } from "./displayChime";

const timed: CalendarDisplayFeedItem = {
  id: "opaque-event",
  original_occurrence_key: "opaque-occurrence",
  start: "2026-12-18T10:30",
  end: "2026-12-18T11:00",
  all_day: false,
  safe_label: "Published plan",
  member_accents: [],
};

describe("native display chime schedule", () => {
  it("uses the feed timezone and excludes earlier or later minutes", () => {
    expect(
      dueDisplayChimes(
        [timed],
        "Europe/Berlin",
        new Date("2026-12-18T09:25:00Z"),
      ),
    ).toEqual(["opaque-event\u0000opaque-occurrence\u00002026-12-18T10:30"]);
    expect(
      dueDisplayChimes(
        [timed],
        "Europe/Berlin",
        new Date("2026-12-18T09:26:00Z"),
      ),
    ).toEqual([]);
  });

  it("excludes all-day and missing display-safe occurrences", () => {
    expect(
      dueDisplayChimes(
        [
          { ...timed, all_day: true },
          { ...timed, id: "redacted", safe_label: "" },
        ],
        "Europe/Berlin",
        new Date("2026-12-18T09:25:00Z"),
      ),
    ).toEqual([]);
  });
});
