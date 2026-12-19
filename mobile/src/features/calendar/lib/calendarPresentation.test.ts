import { describe, expect, it } from "vitest";

import {
  buildCalendarGrid,
  calendarAgendaItems,
  calendarItemsForDate,
  calendarRangeForView,
  formatOccurrenceTimeForDate,
  formatOccurrenceTime,
  groupCalendarItems,
  moveCalendarAnchor,
  sanitizeCalendarFilter,
} from "./calendarPresentation";

describe("native calendar presentation", () => {
  it("builds real six-row months and exclusive API ranges", () => {
    expect(buildCalendarGrid("2026-08-15", "MO")).toHaveLength(42);
    expect(buildCalendarGrid("2026-08-15", "SU")[0]?.date).toBe("2026-07-26");
    expect(calendarRangeForView("month", "2026-08-15", "MO")).toEqual({
      start: "2026-07-27",
      end: "2026-09-07",
    });
  });

  it("moves day, week, month, and agenda anchors without 30-day arithmetic", () => {
    expect(moveCalendarAnchor("2024-02-29", "month", 1)).toBe("2024-03-29");
    expect(moveCalendarAnchor("2025-01-31", "month", 1)).toBe("2025-02-28");
    expect(moveCalendarAnchor("2026-12-18", "week", -1)).toBe("2026-12-11");
    expect(moveCalendarAnchor("2026-12-18", "agenda", 1)).toBe("2027-01-01");
  });

  it("groups one shared occurrence once with authorized projection layers", () => {
    const occurrences = [
      {
        event_id: "event-1",
        original_occurrence_key: "event-1@2026-12-18T10:00",
        display_start_date: "2026-12-18",
        display_start: "2026-12-18T10:00",
        title: "Library club",
      },
      {
        event_id: "event-1",
        original_occurrence_key: "event-1@2026-12-18T10:00",
        display_start_date: "2026-12-18",
        display_start: "2026-12-18T10:00",
        title: "Library club",
      },
    ];
    const layers = [
      {
        id: "school-1",
        layer: "attendance",
        date: "2026-12-18",
        title: "Reading recorded",
      },
    ];

    expect(
      groupCalendarItems(occurrences as never, layers as never)["2026-12-18"],
    ).toHaveLength(2);
  });

  it("uses server calendar dates for bounded overnight and multi-day grouping", () => {
    const carryIn = {
      event_id: "trip",
      original_occurrence_key: "trip@2026-12-30",
      display_start_date: "2026-12-30",
      display_end_date_exclusive: "2027-01-03",
      display_start: "2026-12-30T23:00",
      display_end: "2027-01-03T00:00",
      all_day: false,
      title: "Year crossing trip",
    };
    const duplicate = { ...carryIn };
    const midnightEnd = {
      event_id: "late",
      original_occurrence_key: "late@2027-01-01",
      display_start_date: "2027-01-01",
      display_end_date_exclusive: "2027-01-02",
      display_start: "2027-01-01T23:00",
      display_end: "2027-01-02T00:00",
      all_day: false,
      title: "Midnight finish",
    };

    const grouped = groupCalendarItems(
      [carryIn, duplicate, midnightEnd] as never,
      [],
      { start: "2027-01-01", end: "2027-01-04" },
    );

    expect(grouped["2026-12-30"]).toBeUndefined();
    expect(grouped["2027-01-01"]?.map((item) => item.value.title)).toEqual([
      "Year crossing trip",
      "Midnight finish",
    ]);
    expect(grouped["2027-01-02"]?.map((item) => item.value.title)).toEqual([
      "Year crossing trip",
    ]);
    expect(grouped["2027-01-03"]).toBeUndefined();
  });

  it("derives continuation dates without cloning the editable occurrence", () => {
    const occurrence = {
      event_id: "overnight",
      original_occurrence_key: "moved-original-key",
      display_start_date: "2026-12-18",
      display_end_date_exclusive: "2026-12-20",
      display_start: "2026-12-18T23:00",
      display_end: "2026-12-19T01:00",
      all_day: false,
      title: "Overnight care",
    };
    const grouped = groupCalendarItems([occurrence] as never, []);
    const continuation = calendarItemsForDate(grouped, "2026-12-19");

    expect(continuation).toHaveLength(1);
    expect(continuation[0]?.value).toBe(occurrence);
    expect(continuation[0]).toMatchObject({
      date: "2026-12-19",
      span: "end",
    });
    expect(
      formatOccurrenceTimeForDate(occurrence as never, "2026-12-18", "12h"),
    ).toBe("11:00 PM · continues");
    expect(
      formatOccurrenceTimeForDate(occurrence as never, "2026-12-19", "12h"),
    ).toBe("Continues · until 1:00 AM");
  });

  it("lists a carry-in once in agenda on the first visible day with its true span", () => {
    const occurrence = {
      event_id: "all-day-trip",
      original_occurrence_key: "all-day-trip@2024-02-28",
      display_start_date: "2024-02-28",
      display_end_date_exclusive: "2024-03-02",
      display_start: "2024-02-28T00:00",
      display_end: "2024-03-02T00:00",
      all_day: true,
      title: "Leap trip",
    };
    const grouped = groupCalendarItems([occurrence] as never, []);

    const agenda = calendarAgendaItems(grouped, {
      start: "2024-02-29",
      end: "2024-03-03",
    });

    expect(Object.keys(agenda)).toEqual(["2024-02-29"]);
    expect(agenda["2024-02-29"]?.[0]).toMatchObject({
      span: "middle",
      value: occurrence,
    });
  });

  it("never turns a removed saved member into Everyone", () => {
    const result = sanitizeCalendarFilter(
      {
        member_ids: ["removed-member"],
        member_match: "only",
        include_visible_to: false,
        layers: ["events"],
        scopes: [],
        tags: [],
        statuses: [],
        busy_modes: [],
        homeschool_only: false,
        show_completed_chores: false,
      },
      ["active-member"],
    );

    expect(result.member_ids).toEqual(["removed-member"]);
    expect(result.member_match).toBe("only");
  });

  it("formats all-day and 12/24 hour events without exposing a fake time", () => {
    expect(formatOccurrenceTime({ all_day: true } as never, "12h")).toBe(
      "All day",
    );
    expect(
      formatOccurrenceTime(
        {
          all_day: false,
          display_start: "2026-12-18T15:05",
          display_end: "2026-12-18T16:30",
        } as never,
        "24h",
      ),
    ).toBe("15:05–16:30");
    expect(
      formatOccurrenceTime(
        {
          all_day: false,
          display_start: "2026-12-18T15:05",
          display_end: "2026-12-18T16:30",
        } as never,
        "12h",
      ),
    ).toBe("3:05 PM–4:30 PM");
  });
});
