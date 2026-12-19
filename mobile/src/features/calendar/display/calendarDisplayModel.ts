import type {
  CalendarDisplayFeed,
  CalendarDisplayFeedItem,
  CalendarDisplayPreset,
  CalendarLayerItem,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";

import { addCalendarDays } from "../lib/calendarPresentation";

export type CalendarDisplayLayoutItem = {
  accents: string[];
  allDay: boolean;
  end: string;
  id: string;
  kind: "event" | "layer";
  start: string;
  title: string;
};

export type HouseholdClock = {
  date: string;
  dateTime: string;
  time: string;
};

export function normalizeSafeFeedItems(
  items: CalendarDisplayFeedItem[],
): CalendarDisplayLayoutItem[] {
  return items.map((item) => ({
    accents: [],
    allDay: item.all_day,
    end: item.end,
    id: item.id,
    kind: "event",
    start: item.start,
    title: item.safe_label,
  }));
}

export function availablePairedDisplayPresets(
  feed: CalendarDisplayFeed,
): CalendarDisplayPreset[] {
  const requested = [feed.policy.preset, ...feed.policy.rotate_presets];
  return [...new Set(requested)].filter((preset) => {
    if (preset === feed.preset || preset === "today") return true;
    if (feed.preset === "week") return preset === "week";
    if (feed.preset !== "month" || preset !== "week") return false;
    return (
      feed.household_date.slice(0, 7) ===
      addCalendarDays(feed.household_date, 6).slice(0, 7)
    );
  });
}

export function normalizeAuthorizedItems(
  occurrences: CalendarOccurrence[],
  layers: CalendarLayerItem[],
): CalendarDisplayLayoutItem[] {
  return [
    ...occurrences.map((item) => ({
      accents: item.color ? [item.color] : [],
      allDay: item.all_day,
      end: item.all_day ? item.display_end_date_exclusive : item.display_end,
      id: `${item.event_id}:${item.original_occurrence_key}`,
      kind: "event" as const,
      start: item.display_start,
      title: item.title,
    })),
    ...layers.map((item) => ({
      accents: [],
      allDay: true,
      end: item.end_date_exclusive,
      id: `${item.layer}:${item.id}`,
      kind: "layer" as const,
      start: item.date,
      title: item.title,
    })),
  ];
}

export function householdClock(now: Date, timezone: string): HouseholdClock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    month: "2-digit",
    timeZone: timezone,
    year: "numeric",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const date = `${value("year")}-${value("month")}-${value("day")}`;
  const hour = value("hour") === "24" ? "00" : value("hour");
  const time = `${hour}:${value("minute")}`;
  return { date, dateTime: `${date}T${time}`, time };
}

function itemEndExclusive(item: CalendarDisplayLayoutItem): string {
  if (item.allDay) return item.end.slice(0, 10);
  const endDate = item.end.slice(0, 10);
  return /T00:00(?::00)?$/.test(item.end)
    ? endDate
    : addCalendarDays(endDate, 1);
}

export function itemOccursOn(
  item: CalendarDisplayLayoutItem,
  date: string,
): boolean {
  return item.start.slice(0, 10) <= date && date < itemEndExclusive(item);
}

export function itemsForDate(
  items: CalendarDisplayLayoutItem[],
  date: string,
): CalendarDisplayLayoutItem[] {
  return items
    .filter((item) => itemOccursOn(item, date))
    .sort((left, right) => {
      if (left.allDay !== right.allDay) return left.allDay ? -1 : 1;
      return (
        left.start.localeCompare(right.start) ||
        left.title.localeCompare(right.title)
      );
    });
}

export function isCurrentItem(
  item: CalendarDisplayLayoutItem,
  clock: HouseholdClock,
): boolean {
  return (
    !item.allDay && item.start <= clock.dateTime && clock.dateTime < item.end
  );
}

export function isFinishedItem(
  item: CalendarDisplayLayoutItem,
  clock: HouseholdClock,
): boolean {
  return !item.allDay && item.end <= clock.dateTime;
}

export function formatDisplayClock(
  time: string,
  format: "12h" | "24h" = "24h",
): string {
  if (format === "24h") return time;
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours! % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours! < 12 ? "AM" : "PM"}`;
}

export function formatDisplayItemTime(
  item: CalendarDisplayLayoutItem,
  date: string,
  format: "12h" | "24h" = "24h",
): string {
  if (item.allDay) return "All day";
  const startsToday = item.start.slice(0, 10) === date;
  const endsToday = item.end.slice(0, 10) === date;
  if (!startsToday && endsToday)
    return `Until ${formatDisplayClock(item.end.slice(11, 16), format)}`;
  if (!startsToday) return "Continues";
  if (!endsToday || /T00:00(?::00)?$/.test(item.end))
    return `From ${formatDisplayClock(item.start.slice(11, 16), format)}`;
  return `${formatDisplayClock(item.start.slice(11, 16), format)}–${formatDisplayClock(item.end.slice(11, 16), format)}`;
}

export function rotatingWindow<T>(
  items: T[],
  maximum: number,
  now: Date,
  reducedMotion: boolean,
): T[] {
  if (items.length <= maximum) return items;
  const start = reducedMotion
    ? 0
    : Math.floor(now.getTime() / 10_000) % items.length;
  return Array.from(
    { length: maximum },
    (_, index) => items[(start + index) % items.length]!,
  ).filter(Boolean);
}

export function isDisplaySleeping(
  schedule: { enabled: boolean; start: string; end: string; timezone: string },
  now: Date,
): boolean {
  if (!schedule.enabled) return false;
  const local = householdClock(now, schedule.timezone).time;
  return schedule.start <= schedule.end
    ? local >= schedule.start && local < schedule.end
    : local >= schedule.start || local < schedule.end;
}
