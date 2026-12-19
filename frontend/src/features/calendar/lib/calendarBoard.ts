import type {
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";

import {
  addCalendarDays,
  formatCalendarDay,
  formatCalendarTime,
} from "./calendarDate";

export type TimedOccurrenceLayout = {
  occurrence: CalendarOccurrence;
  startMinute: number;
  endMinute: number;
  column: number;
  columnCount: number;
};

export function calendarOccurrenceMemberNames(
  occurrence: CalendarOccurrence,
  members: CalendarMember[],
): string {
  if (occurrence.scope === "family") return "Everyone";
  const ids = new Set([
    ...occurrence.participant_member_ids,
    ...occurrence.driver_member_ids,
  ]);
  const names = members
    .filter(({ id }) => ids.has(id))
    .map(({ display_name }) => display_name);
  return names.length > 0 ? names.join(", ") : "Shared plan";
}

export function calendarOccurrenceKey(occurrence: CalendarOccurrence): string {
  return `${occurrence.event_id}:${occurrence.original_occurrence_key}`;
}

export function occurrencesForDate(
  occurrences: CalendarOccurrence[],
  date: string,
): CalendarOccurrence[] {
  const seen = new Set<string>();
  return occurrences
    .filter(
      (occurrence) =>
        occurrence.display_start_date <= date &&
        date < occurrence.display_end_date_exclusive,
    )
    .filter((occurrence) => {
      const key = calendarOccurrenceKey(occurrence);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => {
      if (left.all_day !== right.all_day) return left.all_day ? -1 : 1;
      return (
        left.display_start.localeCompare(right.display_start) ||
        left.title.localeCompare(right.title)
      );
    });
}

export function layerItemsForDate(
  items: CalendarLayerItem[],
  date: string,
): CalendarLayerItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (item.date !== date) return false;
    const key = `${item.layer}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function uniqueOccurrences(
  occurrences: CalendarOccurrence[],
): CalendarOccurrence[] {
  const seen = new Set<string>();
  return occurrences.filter((occurrence) => {
    const key = calendarOccurrenceKey(occurrence);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function localMinute(value: string): number {
  const time = value.includes("T") ? value.split("T")[1]?.slice(0, 5) : "";
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return 0;
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

export function occurrenceIntervalOnDate(
  occurrence: CalendarOccurrence,
  date: string,
): { startMinute: number; endMinute: number } {
  const startMinute =
    occurrence.display_start_date === date
      ? localMinute(occurrence.display_start)
      : 0;
  const displayEndDate = occurrence.display_end.slice(0, 10);
  let endMinute =
    displayEndDate === date ? localMinute(occurrence.display_end) : 1440;
  if (endMinute <= startMinute) endMinute = Math.min(1440, startMinute + 30);
  return { startMinute, endMinute };
}

export function occurrenceSegmentLabel(
  occurrence: CalendarOccurrence,
  date: string,
  timeFormat: "12h" | "24h",
): string {
  const first = occurrence.display_start_date;
  const last = addCalendarDays(occurrence.display_end_date_exclusive, -1);
  if (occurrence.all_day) {
    if (first === last) return "All day";
    if (date === first) return "All day · starts";
    if (date === last) return "All day · ends today";
    return "All day · continues";
  }
  const start = formatCalendarTime(occurrence.display_start, timeFormat);
  const end = formatCalendarTime(occurrence.display_end, timeFormat);
  if (first === last) return `${start}–${end}`;
  if (date === first) return `${start} · continues`;
  if (date === last) return `Continues · ends ${end}`;
  return "Continues all day";
}

export function occurrenceSpanLabel(occurrence: CalendarOccurrence): string {
  const first = occurrence.display_start_date;
  const last = addCalendarDays(occurrence.display_end_date_exclusive, -1);
  if (first === last) {
    return formatCalendarDay(first, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }
  return `${formatCalendarDay(first, { month: "short", day: "numeric" })}–${formatCalendarDay(last, { month: "short", day: "numeric", year: "numeric" })}`;
}

function layoutCluster(
  cluster: Array<{
    occurrence: CalendarOccurrence;
    startMinute: number;
    endMinute: number;
  }>,
): TimedOccurrenceLayout[] {
  const columnEnds: number[] = [];
  const placed = cluster.map((item) => {
    let column = columnEnds.findIndex((end) => end <= item.startMinute);
    if (column < 0) column = columnEnds.length;
    columnEnds[column] = item.endMinute;
    return { ...item, column };
  });
  const columnCount = Math.max(1, columnEnds.length);
  return placed.map((item) => ({ ...item, columnCount }));
}

export function layoutTimedOccurrences(
  occurrences: CalendarOccurrence[],
  date: string,
): TimedOccurrenceLayout[] {
  const sorted = occurrences
    .filter((occurrence) => !occurrence.all_day)
    .map((occurrence) => ({
      occurrence,
      ...occurrenceIntervalOnDate(occurrence, date),
    }))
    .sort(
      (left, right) =>
        left.startMinute - right.startMinute ||
        left.endMinute - right.endMinute ||
        left.occurrence.title.localeCompare(right.occurrence.title),
    );
  const result: TimedOccurrenceLayout[] = [];
  let cluster: typeof sorted = [];
  let clusterEnd = -1;
  for (const item of sorted) {
    if (cluster.length > 0 && item.startMinute >= clusterEnd) {
      result.push(...layoutCluster(cluster));
      cluster = [];
      clusterEnd = -1;
    }
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.endMinute);
  }
  if (cluster.length > 0) result.push(...layoutCluster(cluster));
  return result;
}

export function householdClock(
  now: Date,
  timezone: string,
): { date: string; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    minute: Number(value("hour")) * 60 + Number(value("minute")),
  };
}
