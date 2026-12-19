import type { CalendarViewMode } from "@family-manager/family-api";

export type CalendarWeekStart = "SU" | "MO";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseCalendarDate(value: string): Date {
  const match = DATE_PATTERN.exec(value);
  if (match === null) throw new Error(`Invalid calendar date: ${value}`);
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    12,
  );
  if (formatCalendarDate(date) !== value) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return date;
}

export function formatCalendarDate(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

export function todayCalendarDate(): string {
  return formatCalendarDate(new Date());
}

export function addCalendarDays(value: string, days: number): string {
  const date = parseCalendarDate(value);
  date.setDate(date.getDate() + days);
  return formatCalendarDate(date);
}

export function startOfCalendarWeek(
  value: string,
  weekStart: CalendarWeekStart,
): string {
  const day = parseCalendarDate(value).getDay();
  const offset = weekStart === "SU" ? day : (day + 6) % 7;
  return addCalendarDays(value, -offset);
}

export function shiftCalendarAnchor(
  value: string,
  mode: CalendarViewMode,
  direction: -1 | 1,
): string {
  if (mode === "today" || mode === "day")
    return addCalendarDays(value, direction);
  if (mode === "week") return addCalendarDays(value, direction * 7);
  if (mode === "agenda") return addCalendarDays(value, direction * 30);
  const date = parseCalendarDate(value);
  const requestedDay = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + direction);
  const finalDay = new Date(
    date.getFullYear(),
    date.getMonth() + 1,
    0,
    12,
  ).getDate();
  date.setDate(Math.min(requestedDay, finalDay));
  return formatCalendarDate(date);
}

export function buildCalendarMonth(
  anchor: string,
  weekStart: CalendarWeekStart,
): Array<{ date: string; inMonth: boolean }> {
  const selected = parseCalendarDate(anchor);
  const firstOfMonth = formatCalendarDate(
    new Date(selected.getFullYear(), selected.getMonth(), 1, 12),
  );
  const firstCell = startOfCalendarWeek(firstOfMonth, weekStart);
  return Array.from({ length: 42 }, (_, index) => {
    const date = addCalendarDays(firstCell, index);
    const parsed = parseCalendarDate(date);
    return { date, inMonth: parsed.getMonth() === selected.getMonth() };
  });
}

export function calendarRangeForView(
  anchor: string,
  mode: CalendarViewMode,
  weekStart: CalendarWeekStart,
): { start: string; end: string } {
  if (mode === "today" || mode === "day") {
    return { start: anchor, end: addCalendarDays(anchor, 1) };
  }
  if (mode === "week") {
    const start = startOfCalendarWeek(anchor, weekStart);
    return { start, end: addCalendarDays(start, 7) };
  }
  if (mode === "agenda") {
    return { start: anchor, end: addCalendarDays(anchor, 60) };
  }
  const month = buildCalendarMonth(anchor, weekStart);
  return { start: month[0].date, end: addCalendarDays(month[41].date, 1) };
}

export function formatCalendarTime(
  localDateTime: string,
  timeFormat: "12h" | "24h",
): string {
  const time = localDateTime.includes("T")
    ? localDateTime.split("T")[1]?.slice(0, 5)
    : localDateTime.slice(0, 5);
  if (time === undefined || !/^\d{2}:\d{2}$/.test(time)) return localDateTime;
  const [hours, minutes] = time.split(":").map(Number);
  if (timeFormat === "24h")
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "am" : "pm"}`;
}

export function formatCalendarDay(
  value: string,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(undefined, options).format(
    parseCalendarDate(value),
  );
}
