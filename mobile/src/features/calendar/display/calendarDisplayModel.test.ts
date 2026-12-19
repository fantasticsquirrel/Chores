import type { CalendarDisplayFeedItem } from "@family-manager/family-api/models/calendar";
import { describe, expect, it } from "vitest";

import {
  itemOccursOn,
  normalizeSafeFeedItems,
  type CalendarDisplayLayoutItem,
} from "./calendarDisplayModel";

function item(
  input: Partial<CalendarDisplayLayoutItem> &
    Pick<CalendarDisplayLayoutItem, "start" | "end">,
): CalendarDisplayLayoutItem {
  return {
    accents: [],
    allDay: false,
    id: "opaque",
    kind: "event",
    title: "Safe plan",
    ...input,
  };
}

describe("paired calendar display model", () => {
  it("does not carry member accents into the shared layout", () => {
    const safeItem: CalendarDisplayFeedItem = {
      id: "opaque",
      original_occurrence_key: "private-source-key",
      start: "2026-12-18T10:00",
      end: "2026-12-18T11:00",
      all_day: false,
      safe_label: "Published family plan",
      member_accents: ["#123456"],
    };

    expect(normalizeSafeFeedItems([safeItem])).toEqual([
      {
        accents: [],
        allDay: false,
        end: "2026-12-18T11:00",
        id: "opaque",
        kind: "event",
        start: "2026-12-18T10:00",
        title: "Published family plan",
      },
    ]);
  });

  it("honors exclusive midnight and multi-day bounds", () => {
    const midnight = item({
      start: "2026-12-18T22:00",
      end: "2026-12-19T00:00",
    });
    const multiDay = item({
      start: "2026-12-18T22:00",
      end: "2026-12-20T01:00",
    });

    expect(itemOccursOn(midnight, "2026-12-18")).toBe(true);
    expect(itemOccursOn(midnight, "2026-12-19")).toBe(false);
    expect(itemOccursOn(multiDay, "2026-12-18")).toBe(true);
    expect(itemOccursOn(multiDay, "2026-12-19")).toBe(true);
    expect(itemOccursOn(multiDay, "2026-12-20")).toBe(true);
    expect(itemOccursOn(multiDay, "2026-12-21")).toBe(false);
  });
});
