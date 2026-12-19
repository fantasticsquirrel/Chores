import type { RequestQuery } from "./client-core";
import type {
  CalendarFilter,
  CalendarRecurrenceRule,
  EventTime,
} from "./models/calendar";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const DAY_MS = 86_400_000;

export const MAX_CALENDAR_RANGE_DAYS = 62;
export const MAX_CALENDAR_RANGE_PAGE_SIZE = 500;

export function calendarRangeLengthDays(start: string, end: string): number {
  return (parseDate(end) - parseDate(start)) / DAY_MS;
}

export function validateCalendarRange(start: string, end: string): void {
  const days = calendarRangeLengthDays(start, end);
  if (days <= 0) {
    throw new RangeError("Calendar range end must be after start.");
  }
  if (days > MAX_CALENDAR_RANGE_DAYS) {
    throw new RangeError(
      `Calendar ranges cannot exceed ${MAX_CALENDAR_RANGE_DAYS} days.`,
    );
  }
}

export function validateCalendarPageLimit(
  limit: number | undefined,
  maximum = MAX_CALENDAR_RANGE_PAGE_SIZE,
): void {
  if (
    limit !== undefined &&
    (!Number.isSafeInteger(limit) || limit < 1 || limit > maximum)
  ) {
    throw new RangeError(
      `Calendar page limit must be between 1 and ${maximum}.`,
    );
  }
}

export function validateEventTime(time: EventTime): void {
  if (time.timezone.trim().length === 0) {
    throw new TypeError("Event timezone must be an IANA timezone name.");
  }
  if (time.all_day) {
    validateCalendarDate(time.start);
    validateCalendarDate(time.end);
    if (time.end <= time.start) {
      throw new RangeError(
        "All-day events require an exclusive end after start.",
      );
    }
    return;
  }
  validateLocalDateTime(time.start);
  validateLocalDateTime(time.end);
  if (time.end <= time.start) {
    throw new RangeError("Timed event end must be after start.");
  }
}

export function halfOpenIntervalsOverlap<T extends string | number>(
  startA: T,
  endA: T,
  startB: T,
  endB: T,
): boolean {
  return startA < endB && startB < endA;
}

export function addMinutesToLocalDateTime(
  value: string,
  minutes: number,
): string {
  const parts = parseLocalDateTime(value);
  if (!Number.isSafeInteger(minutes)) {
    throw new TypeError("Minutes must be a safe integer.");
  }
  const date = new Date(
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute + minutes,
      parts.second,
    ),
  );
  const includeSeconds = parts.hasSeconds || date.getUTCSeconds() !== 0;
  const datePart = date.toISOString().slice(0, 10);
  const timePart = date.toISOString().slice(11, includeSeconds ? 19 : 16);
  return `${datePart}T${timePart}`;
}

export function formatCalendarLocalTime(
  value: string,
  format: "12h" | "24h",
): string {
  const { hour, minute } = parseLocalDateTime(value);
  if (format === "24h") {
    return `${twoDigits(hour)}:${twoDigits(minute)}`;
  }
  const period = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${twoDigits(minute)} ${period}`;
}

export function calendarFilterQuery(filter: CalendarFilter): RequestQuery {
  return {
    member_id: filter.member_ids,
    member_match: filter.member_match,
    include_visible_to: filter.include_visible_to,
    layer: filter.layers,
    scope: filter.scopes,
    tag: filter.tags,
    status: filter.statuses,
    busy_mode: filter.busy_modes,
    conflict: filter.conflict,
    location_query: filter.location_query,
    homeschool_only: filter.homeschool_only,
    show_completed_chores: filter.show_completed_chores,
  };
}

export function calendarFilterBody(filter: CalendarFilter): RequestQuery {
  return Object.fromEntries(
    Object.entries(calendarFilterQuery(filter)).filter(
      ([, value]) =>
        value !== undefined &&
        value !== null &&
        (!Array.isArray(value) || value.length > 0),
    ),
  );
}

export function withCalendarRecurrenceDefaults(
  recurrence: Partial<CalendarRecurrenceRule> &
    Pick<CalendarRecurrenceRule, "frequency">,
): CalendarRecurrenceRule {
  return {
    frequency: recurrence.frequency,
    interval: recurrence.interval ?? 1,
    weekdays: recurrence.weekdays ?? [],
    month_days: recurrence.month_days ?? [],
    months: recurrence.months ?? [],
    end: recurrence.end ?? { kind: "never" },
    nonexistent_time: "skip",
    ambiguous_time: recurrence.ambiguous_time ?? "earlier",
    short_month: recurrence.short_month ?? "skip",
    leap_day: recurrence.leap_day ?? "leap_years_only",
    excluded_dates: recurrence.excluded_dates ?? [],
    additional_dates: recurrence.additional_dates ?? [],
    ...(recurrence.ordinal_weekday === undefined
      ? {}
      : { ordinal_weekday: recurrence.ordinal_weekday }),
  };
}

function parseDate(value: string): number {
  const match = DATE_PATTERN.exec(value);
  if (match === null) {
    throw new TypeError(`${value} is not a valid calendar date.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new TypeError(`${value} is not a valid calendar date.`);
  }
  return timestamp;
}

function validateCalendarDate(value: string): void {
  parseDate(value);
}

function validateLocalDateTime(value: string): void {
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(value)) {
    throw new TypeError("Local date-time must be supplied without an offset.");
  }
  parseLocalDateTime(value);
}

function parseLocalDateTime(value: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  hasSeconds: boolean;
} {
  const match = LOCAL_DATE_TIME_PATTERN.exec(value);
  if (match === null) {
    throw new TypeError(`${value} is not a valid ISO local date-time.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? 0);
  parseDate(`${match[1]}-${match[2]}-${match[3]}`);
  if (hour > 23 || minute > 59 || second > 59) {
    throw new TypeError(`${value} is not a valid ISO local date-time.`);
  }
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    hasSeconds: match[6] !== undefined,
  };
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}
