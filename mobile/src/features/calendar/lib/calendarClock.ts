import type { CalendarOccurrence } from "@family-manager/family-api/models/calendar";

export type HouseholdCalendarClock = {
  date: string;
  dateTime: string;
  minute: number;
  time: string;
};

export function householdCalendarClock(
  now: Date,
  timezone: string,
): HouseholdCalendarClock | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      timeZone: timezone,
      year: "numeric",
    }).formatToParts(now);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value ?? "";
    const date = `${value("year")}-${value("month")}-${value("day")}`;
    const time = `${value("hour")}:${value("minute")}`;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(`${date}T${time}`)) return null;
    return {
      date,
      dateTime: `${date}T${time}`,
      minute: Number(value("hour")) * 60 + Number(value("minute")),
      time,
    };
  } catch {
    return null;
  }
}

export function currentAndNextOccurrences(
  occurrences: CalendarOccurrence[],
  date: string,
  clock: HouseholdCalendarClock,
): {
  current: CalendarOccurrence[];
  next: CalendarOccurrence[];
} {
  if (clock.date !== date) return { current: [], next: [] };
  const timed = occurrences
    .filter((item) => !item.all_day)
    .sort(
      (left, right) =>
        left.display_start.localeCompare(right.display_start) ||
        left.title.localeCompare(right.title),
    );
  const current = timed.filter(
    (item) =>
      item.display_start <= clock.dateTime && clock.dateTime < item.display_end,
  );
  const upcoming = timed.filter(
    (item) =>
      item.display_start_date === date && item.display_start > clock.dateTime,
  );
  const nextStart = upcoming[0]?.display_start;
  return {
    current,
    next: nextStart
      ? upcoming.filter((item) => item.display_start === nextStart)
      : [],
  };
}
