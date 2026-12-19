import type {
  CalendarLayerItem,
  CalendarOccurrence,
} from "@family-manager/family-api";

import {
  householdClock,
  layerItemsForDate,
  layoutTimedOccurrences,
  occurrenceSegmentLabel,
  occurrencesForDate,
} from "./calendarBoard";

const baseOccurrence: CalendarOccurrence = {
  event_id: "trip",
  event_version: 1,
  original_occurrence_key: "2026-12-31T23:00",
  original_start_local: "2026-12-31T23:00",
  display_start: "2026-12-31T23:00",
  display_end: "2027-01-02T01:00",
  display_start_date: "2026-12-31",
  display_end_date_exclusive: "2027-01-03",
  timezone: "Europe/Berlin",
  all_day: false,
  title: "New year trip",
  scope: "selected",
  status: "confirmed",
  busy_mode: "busy",
  tags: [],
  participant_member_ids: ["child:1"],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event"],
  allowed_actions: ["view"],
};

describe("calendar board date presentation", () => {
  it("includes continuation dates using exclusive local-date bounds and deduplicates occurrences", () => {
    expect(
      occurrencesForDate(
        [baseOccurrence, { ...baseOccurrence, event_version: 2 }],
        "2027-01-01",
      ),
    ).toEqual([baseOccurrence]);
    expect(occurrencesForDate([baseOccurrence], "2027-01-03")).toEqual([]);
  });

  it("keeps exact-midnight endings exclusive and moved instances on their display date", () => {
    const midnight = {
      ...baseOccurrence,
      event_id: "midnight",
      original_occurrence_key: "2027-01-01T22:00",
      display_start: "2027-01-01T22:00",
      display_end: "2027-01-02T00:00",
      display_start_date: "2027-01-01",
      display_end_date_exclusive: "2027-01-02",
    };
    const moved = {
      ...baseOccurrence,
      event_id: "moved",
      original_occurrence_key: "2027-01-01T09:00",
      display_start: "2027-01-05T09:00",
      display_end: "2027-01-05T10:00",
      display_start_date: "2027-01-05",
      display_end_date_exclusive: "2027-01-06",
    };
    expect(occurrencesForDate([midnight], "2027-01-02")).toEqual([]);
    expect(occurrencesForDate([moved], "2027-01-01")).toEqual([]);
    expect(occurrencesForDate([moved], "2027-01-05")).toEqual([moved]);
  });

  it("does not duplicate a layer item on its local date", () => {
    const item: CalendarLayerItem = {
      id: "attendance:1",
      layer: "attendance" as const,
      date: "2027-01-01",
      end_date_exclusive: "2027-01-02",
      title: "Recorded school day",
      member_ids: ["child:1"],
      status: "present",
      informational: true,
    };
    expect(layerItemsForDate([item, { ...item }], "2027-01-01")).toEqual([
      item,
    ]);
  });

  it("labels the local beginning, continuation, and ending without repeating the wrong time range", () => {
    expect(occurrenceSegmentLabel(baseOccurrence, "2026-12-31", "12h")).toBe(
      "11:00 pm · continues",
    );
    expect(occurrenceSegmentLabel(baseOccurrence, "2027-01-01", "12h")).toBe(
      "Continues all day",
    );
    expect(occurrenceSegmentLabel(baseOccurrence, "2027-01-02", "12h")).toBe(
      "Continues · ends 1:00 am",
    );
  });

  it("uses half-open intervals when assigning real overlap columns", () => {
    const occurrence = (id: string, start: string, end: string) => ({
      ...baseOccurrence,
      event_id: id,
      original_occurrence_key: start,
      display_start: start,
      display_end: end,
      display_start_date: "2027-01-02",
      display_end_date_exclusive: "2027-01-03",
    });
    const layout = layoutTimedOccurrences(
      [
        occurrence("a", "2027-01-02T09:00", "2027-01-02T10:00"),
        occurrence("b", "2027-01-02T09:30", "2027-01-02T10:30"),
        occurrence("c", "2027-01-02T10:30", "2027-01-02T11:00"),
      ],
      "2027-01-02",
    );
    expect(
      layout.map(({ column, columnCount }) => [column, columnCount]),
    ).toEqual([
      [0, 2],
      [1, 2],
      [0, 1],
    ]);
  });

  it("derives today and current minutes in the household zone", () => {
    expect(
      householdClock(new Date("2027-01-01T00:30:00Z"), "America/Chicago"),
    ).toEqual({ date: "2026-12-31", minute: 18 * 60 + 30 });
  });
});
