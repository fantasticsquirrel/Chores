import {
  addCalendarDays,
  buildCalendarMonth,
  calendarRangeForView,
  formatCalendarTime,
  parseCalendarDate,
  shiftCalendarAnchor,
  startOfCalendarWeek,
} from "./calendarDate";

describe("calendar date helpers", () => {
  it("keeps local dates stable across daylight-saving boundaries", () => {
    expect(addCalendarDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addCalendarDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addCalendarDays("2026-11-01", 1)).toBe("2026-11-02");
  });

  it("calculates Sunday and Monday week starts without UTC conversion", () => {
    expect(startOfCalendarWeek("2026-12-18", "SU")).toBe("2026-12-13");
    expect(startOfCalendarWeek("2026-12-18", "MO")).toBe("2026-12-14");
  });

  it("builds a six-row month including leading and trailing dates", () => {
    const cells = buildCalendarMonth("2026-08-19", "SU");
    expect(cells).toHaveLength(42);
    expect(cells[0]).toMatchObject({ date: "2026-07-26", inMonth: false });
    expect(cells[41]).toMatchObject({ date: "2026-09-05", inMonth: false });
  });

  it("returns half-open bounded ranges for every view", () => {
    expect(calendarRangeForView("2026-12-18", "today", "SU")).toEqual({
      start: "2026-12-18",
      end: "2026-12-19",
    });
    expect(calendarRangeForView("2026-12-18", "week", "MO")).toEqual({
      start: "2026-12-14",
      end: "2026-12-21",
    });
    expect(calendarRangeForView("2026-12-18", "month", "SU")).toEqual({
      start: "2026-11-29",
      end: "2027-01-10",
    });
    expect(calendarRangeForView("2026-12-18", "agenda", "SU")).toEqual({
      start: "2026-12-18",
      end: "2027-02-16",
    });
  });

  it("shifts anchors by the visible period", () => {
    expect(shiftCalendarAnchor("2026-12-31", "today", 1)).toBe("2027-01-01");
    expect(shiftCalendarAnchor("2026-12-18", "week", -1)).toBe("2026-12-11");
    expect(shiftCalendarAnchor("2026-01-31", "month", 1)).toBe("2026-02-28");
  });

  it("formats time without changing the local wall-clock value", () => {
    expect(formatCalendarTime("2026-12-18T15:05", "12h")).toBe("3:05 pm");
    expect(formatCalendarTime("2026-12-18T15:05", "24h")).toBe("15:05");
    expect(parseCalendarDate("2026-12-18").getHours()).toBe(12);
  });
});
