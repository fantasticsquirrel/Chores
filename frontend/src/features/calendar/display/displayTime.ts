import type {
  CalendarDisplayFeed,
  CalendarDisplayFeedItem,
  CalendarDisplayPreset,
  CalendarPublicDisplayPolicy,
} from "@family-manager/family-api";

import {
  addCalendarDays,
  formatCalendarTime,
  parseCalendarDate,
} from "../lib/calendarDate";

export type ZonedClock = {
  date: string;
  time: string;
  dateTime: string;
};

export function zonedClock(now: Date, timezone: string): ZonedClock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((value) => value.type === type)?.value ?? "00";
  const date = `${part("year")}-${part("month")}-${part("day")}`;
  const time = `${part("hour")}:${part("minute")}:${part("second")}`;
  return { date, time, dateTime: `${date}T${time}` };
}

export function isDisplaySleeping(
  policy: CalendarPublicDisplayPolicy,
  now: Date,
): boolean {
  const schedule = policy.sleep_schedule;
  if (!schedule.enabled || schedule.start === schedule.end) return false;
  const current = zonedClock(now, schedule.timezone).time.slice(0, 5);
  if (schedule.start < schedule.end) {
    return current >= schedule.start && current < schedule.end;
  }
  return current >= schedule.start || current < schedule.end;
}

export function itemOccursOnDate(
  item: CalendarDisplayFeedItem,
  date: string,
): boolean {
  const dayEnd = addCalendarDays(date, 1);
  if (item.all_day) {
    return item.start.slice(0, 10) <= date && item.end.slice(0, 10) > date;
  }
  return item.start < `${dayEnd}T00:00` && item.end > `${date}T00:00`;
}

export function itemsOnDate(
  feed: CalendarDisplayFeed,
  date: string,
): CalendarDisplayFeedItem[] {
  return feed.items
    .filter((item) => itemOccursOnDate(item, date))
    .sort((left, right) => left.start.localeCompare(right.start));
}

export function remainingItemsOnDate(
  feed: CalendarDisplayFeed,
  date: string,
  clock: ZonedClock,
): CalendarDisplayFeedItem[] {
  return itemsOnDate(feed, date).filter(
    (item) => item.all_day || item.end > clock.dateTime,
  );
}

export function formatDisplayItemTime(
  item: CalendarDisplayFeedItem,
  date: string,
): string {
  if (item.all_day) return "All day";
  const startsToday = item.start.slice(0, 10) === date;
  const endsToday = item.end.slice(0, 10) === date;
  if (!startsToday && endsToday) {
    return `Until ${formatCalendarTime(item.end, "12h")}`;
  }
  if (!startsToday) return "Continues";
  if (!endsToday || /T00:00(?::00)?$/.test(item.end)) {
    return `From ${formatCalendarTime(item.start, "12h")}`;
  }
  return `${formatCalendarTime(item.start, "12h")}–${formatCalendarTime(item.end, "12h")}`;
}

export function choreCountOnDate(
  feed: CalendarDisplayFeed,
  date: string,
): number {
  return feed.chore_counts?.find((item) => item.date === date)?.count ?? 0;
}

export function choreLabel(count: number): string {
  return `${count} ${count === 1 ? "chore" : "chores"}`;
}

export function displayAuthorizationDeadline(
  feed: CalendarDisplayFeed,
): number {
  return Math.min(
    Date.parse(feed.valid_until),
    Date.parse(feed.credential_expires_at),
  );
}

export function availableDisplayPresets(
  feed: CalendarDisplayFeed,
): CalendarDisplayPreset[] {
  const requested = [feed.policy.preset, ...feed.policy.rotate_presets];
  return [...new Set(requested)].filter((preset) =>
    feedCoversPreset(feed, preset),
  );
}

function feedCoversPreset(
  feed: CalendarDisplayFeed,
  preset: CalendarDisplayPreset,
): boolean {
  if (preset === feed.preset || preset === "today") return true;
  if (feed.preset === "week") return preset === "week";
  if (feed.preset !== "month" || preset !== "week") return false;
  const start = parseCalendarDate(feed.household_date);
  const end = parseCalendarDate(addCalendarDays(feed.household_date, 6));
  return start.getMonth() === end.getMonth();
}
