import { describe, expect, it } from "vitest";

import type { CalendarIcsImportPreview } from "./calendar-coordination";
import {
  calendarImportSelections,
  changeCalendarImportReview,
  initialCalendarImportReview,
} from "./calendar-import-review";

function preview(): CalendarIcsImportPreview {
  return {
    id: "preview-1",
    expires_at: "2026-12-18T22:00:00Z",
    timezone_choices_required: [
      { source_tzid: "Custom/East", candidates: ["Europe/Berlin"] },
      { source_tzid: "Custom/West", candidates: ["Europe/Berlin", "UTC"] },
    ],
    items: [
      {
        id: "new-east",
        title: "Morning plan",
        source_tzid: "Custom/East",
        time: {
          all_day: false,
          start: "2026-12-19T09:00",
          end: "2026-12-19T10:00",
          timezone: "UTC",
        },
        recurrence: null,
        exception_count: 0,
        duplicate: false,
        conflict_count: 0,
        warnings: [],
        action: "create",
      },
      {
        id: "duplicate-west",
        title: "Existing plan",
        source_tzid: "Custom/West",
        time: {
          all_day: false,
          start: "2026-12-20T09:00",
          end: "2026-12-20T10:00",
          timezone: "UTC",
        },
        recurrence: null,
        exception_count: 0,
        duplicate: true,
        conflict_count: 1,
        warnings: [],
        action: "review_update",
      },
      {
        id: "locked-duplicate",
        title: "Other person's plan",
        time: {
          all_day: true,
          start: "2026-12-21",
          end: "2026-12-22",
          timezone: "Europe/Berlin",
        },
        recurrence: null,
        exception_count: 0,
        duplicate: true,
        conflict_count: 0,
        warnings: [],
        action: "skip",
      },
    ],
    skipped: [],
  };
}

describe("calendar import review", () => {
  it("keeps every duplicate skipped until a review explicitly confirms an update", () => {
    const value = preview();
    let review = initialCalendarImportReview(value);
    expect(review).toEqual({
      "new-east": { action: "create", publish: false },
      "duplicate-west": { action: "skip", publish: false },
      "locked-duplicate": { action: "skip", publish: false },
    });
    review = changeCalendarImportReview(value, review, "duplicate-west", {
      action: "review_update",
    });
    review = changeCalendarImportReview(value, review, "locked-duplicate", {
      action: "review_update",
    });
    expect(review["duplicate-west"]?.action).toBe("review_update");
    expect(review["locked-duplicate"]?.action).toBe("skip");
  });

  it("binds choices by each real source TZID and never uses the fallback zone", () => {
    const value = preview();
    let review = initialCalendarImportReview(value);
    review = changeCalendarImportReview(value, review, "duplicate-west", {
      action: "review_update",
    });
    const missing = calendarImportSelections(value, review, {
      "Custom/West": "UTC",
    });
    expect(missing).toEqual(
      expect.objectContaining({ ok: false, item_id: "new-east" }),
    );
    const selected = calendarImportSelections(value, review, {
      "Custom/East": "Europe/Berlin",
      "Custom/West": "UTC",
    });
    expect(selected).toEqual({
      ok: true,
      selections: [
        {
          item_id: "new-east",
          action: "create",
          publish: false,
          timezone: "Europe/Berlin",
        },
        {
          item_id: "duplicate-west",
          action: "review_update",
          publish: false,
          timezone: "UTC",
        },
        {
          item_id: "locked-duplicate",
          action: "skip",
          publish: false,
        },
      ],
    });
  });

  it("publishes only a deliberately selected new item", () => {
    const value = preview();
    let review = initialCalendarImportReview(value);
    review = changeCalendarImportReview(value, review, "new-east", {
      publish: true,
    });
    review = changeCalendarImportReview(value, review, "duplicate-west", {
      action: "review_update",
      publish: true,
    });
    const result = calendarImportSelections(value, review, {
      "Custom/East": "Europe/Berlin",
      "Custom/West": "UTC",
    });
    expect(
      result.ok && result.selections.map(({ publish }) => publish),
    ).toEqual([true, false, false]);
  });

  it("fails closed when an item's source-zone mapping is unavailable", () => {
    const value = preview();
    value.items[0]!.source_tzid = "Missing/Zone";
    expect(
      calendarImportSelections(value, initialCalendarImportReview(value), {}),
    ).toEqual(
      expect.objectContaining({
        ok: false,
        message: expect.stringContaining("No time-zone choices"),
      }),
    );
  });
});
