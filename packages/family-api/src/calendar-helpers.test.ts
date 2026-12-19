import { describe, expect, it } from "vitest";

import {
  addMinutesToLocalDateTime,
  calendarFilterBody,
  calendarFilterQuery,
  calendarRangeLengthDays,
  formatCalendarLocalTime,
  halfOpenIntervalsOverlap,
  validateCalendarRange,
  validateCalendarPageLimit,
  validateEventTime,
} from "./calendar-helpers";
import type { CalendarFilter } from "./models/calendar";

const filter: CalendarFilter = {
  member_ids: ["member-a", "member-b"],
  member_match: "together",
  include_visible_to: false,
  layers: ["events", "chores"],
  scopes: ["family", "selected"],
  tags: ["school"],
  statuses: ["confirmed"],
  busy_modes: ["busy"],
  conflict: true,
  location_query: "library",
  homeschool_only: true,
  show_completed_chores: false,
};

describe("calendar pure helpers", () => {
  it("enforces start-inclusive/end-exclusive ranges of at most 62 days", () => {
    expect(calendarRangeLengthDays("2026-01-01", "2026-03-04")).toBe(62);
    expect(() =>
      validateCalendarRange("2026-01-01", "2026-03-04"),
    ).not.toThrow();
    expect(() => validateCalendarRange("2026-01-01", "2026-03-05")).toThrow(
      "62 days",
    );
    expect(() => validateCalendarRange("2026-01-01", "2026-01-01")).toThrow(
      "after start",
    );
    expect(() => validateCalendarRange("2026-02-30", "2026-03-02")).toThrow(
      "valid calendar date",
    );
  });

  it("enforces the 500-item page ceiling", () => {
    expect(() => validateCalendarPageLimit(undefined)).not.toThrow();
    expect(() => validateCalendarPageLimit(500)).not.toThrow();
    expect(() => validateCalendarPageLimit(501)).toThrow("between 1 and 500");
  });

  it("validates local timed and exclusive all-day event input", () => {
    expect(() =>
      validateEventTime({
        all_day: false,
        start: "2026-12-18T15:30",
        end: "2026-12-18T17:00",
        timezone: "America/Chicago",
      }),
    ).not.toThrow();
    expect(() =>
      validateEventTime({
        all_day: true,
        start: "2026-12-18",
        end: "2026-12-18",
        timezone: "Europe/Berlin",
      }),
    ).toThrow("exclusive end");
    expect(() =>
      validateEventTime({
        all_day: false,
        start: "2026-12-18T15:30Z",
        end: "2026-12-18T17:00Z",
        timezone: "UTC",
      }),
    ).toThrow("without an offset");
  });

  it("uses half-open interval overlap and handles touching ends", () => {
    expect(halfOpenIntervalsOverlap("10:00", "11:00", "11:00", "12:00")).toBe(
      false,
    );
    expect(halfOpenIntervalsOverlap("10:00", "11:01", "11:00", "12:00")).toBe(
      true,
    );
  });

  it("adds default durations without applying host timezone rules", () => {
    expect(addMinutesToLocalDateTime("2026-12-31T23:30", 60)).toBe(
      "2027-01-01T00:30",
    );
  });

  it("formats wall time in 12 and 24 hour modes", () => {
    expect(formatCalendarLocalTime("2026-12-18T00:05", "24h")).toBe("00:05");
    expect(formatCalendarLocalTime("2026-12-18T15:05", "12h")).toBe("3:05 PM");
  });

  it("serializes filters with repeated-key-ready snake_case fields", () => {
    expect(calendarFilterQuery(filter)).toEqual({
      member_id: ["member-a", "member-b"],
      member_match: "together",
      include_visible_to: false,
      layer: ["events", "chores"],
      scope: ["family", "selected"],
      tag: ["school"],
      status: ["confirmed"],
      busy_mode: ["busy"],
      conflict: true,
      location_query: "library",
      homeschool_only: true,
      show_completed_chores: false,
    });
  });

  it("serializes private-read bodies without empty filter arrays", () => {
    expect(calendarFilterBody(filter)).toEqual({
      member_id: ["member-a", "member-b"],
      member_match: "together",
      include_visible_to: false,
      layer: ["events", "chores"],
      scope: ["family", "selected"],
      tag: ["school"],
      status: ["confirmed"],
      busy_mode: ["busy"],
      conflict: true,
      location_query: "library",
      homeschool_only: true,
      show_completed_chores: false,
    });
    expect(
      calendarFilterBody({
        ...filter,
        member_ids: [],
        layers: [],
        scopes: [],
        tags: [],
        statuses: [],
        busy_modes: [],
        location_query: undefined,
      }),
    ).toEqual({
      member_match: "together",
      include_visible_to: false,
      conflict: true,
      homeschool_only: true,
      show_completed_chores: false,
    });
  });
});
