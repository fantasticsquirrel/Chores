import type {
  CalendarFilter,
  CalendarLayerItem,
  CalendarOccurrence,
  CalendarViewMode,
} from "@family-manager/family-api/models/calendar";

export type { CalendarViewMode } from "@family-manager/family-api/models/calendar";
export type CalendarWeekStart = "SU" | "MO";
export type CalendarTimeFormat = "12h" | "24h";

export type CalendarGroupedItem =
  | { key: string; kind: "event"; date: string; value: CalendarOccurrence }
  | { key: string; kind: "layer"; date: string; value: CalendarLayerItem };

export type CalendarSpanPosition = "single" | "start" | "middle" | "end";
export type CalendarPresentedItem = CalendarGroupedItem & {
  span: CalendarSpanPosition;
};

export type CalendarDateRange = { start: string; end: string };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(date: string): Date {
  if (!DATE_PATTERN.test(date)) throw new Error("Expected YYYY-MM-DD date.");
  const parsed = new Date(`${date}T12:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf()) || toDateString(parsed) !== date)
    throw new Error("Expected a valid calendar date.");
  return parsed;
}

function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addCalendarDays(date: string, days: number): string {
  const next = parseDate(date);
  next.setUTCDate(next.getUTCDate() + days);
  return toDateString(next);
}

export function startOfCalendarWeek(
  date: string,
  weekStart: CalendarWeekStart,
): string {
  const parsed = parseDate(date);
  const weekday = parsed.getUTCDay();
  const offset = weekStart === "SU" ? weekday : (weekday + 6) % 7;
  return addCalendarDays(date, -offset);
}

export function buildCalendarGrid(
  anchor: string,
  weekStart: CalendarWeekStart,
): Array<{ date: string; day: number; inMonth: boolean }> {
  const parsed = parseDate(anchor);
  const monthStart = `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const first = startOfCalendarWeek(monthStart, weekStart);
  return Array.from({ length: 42 }, (_, index) => {
    const date = addCalendarDays(first, index);
    return {
      date,
      day: Number(date.slice(8, 10)),
      inMonth: date.slice(0, 7) === anchor.slice(0, 7),
    };
  });
}

export function calendarRangeForView(
  mode: CalendarViewMode,
  anchor: string,
  weekStart: CalendarWeekStart,
): { start: string; end: string } {
  if (mode === "today" || mode === "day")
    return { start: anchor, end: addCalendarDays(anchor, 1) };
  if (mode === "week") {
    const start = startOfCalendarWeek(anchor, weekStart);
    return { start, end: addCalendarDays(start, 7) };
  }
  if (mode === "agenda")
    return { start: anchor, end: addCalendarDays(anchor, 62) };
  const grid = buildCalendarGrid(anchor, weekStart);
  const start = grid[0]?.date ?? anchor;
  return { start, end: addCalendarDays(start, 42) };
}

export function moveCalendarAnchor(
  anchor: string,
  mode: CalendarViewMode,
  direction: -1 | 1,
): string {
  if (mode === "today" || mode === "day")
    return addCalendarDays(anchor, direction);
  if (mode === "week") return addCalendarDays(anchor, direction * 7);
  if (mode === "agenda") return addCalendarDays(anchor, direction * 14);
  const parsed = parseDate(anchor);
  const targetMonth = parsed.getUTCMonth() + direction;
  const targetYear = parsed.getUTCFullYear() + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const last = new Date(
    Date.UTC(targetYear, normalizedMonth + 1, 0, 12),
  ).getUTCDate();
  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, "0")}-${String(Math.min(parsed.getUTCDate(), last)).padStart(2, "0")}`;
}

function localClock(value: string): string {
  const match = /T(\d{2}):(\d{2})/.exec(value);
  return match ? `${match[1]}:${match[2]}` : "";
}

export function formatCalendarClock(
  value: string,
  format: CalendarTimeFormat,
): string {
  const clock = localClock(value);
  if (format === "24h" || clock === "") return clock;
  const [hours, minutes] = clock.split(":").map(Number);
  return `${hours! % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours! < 12 ? "AM" : "PM"}`;
}

export function calendarOccurrenceSpan(
  occurrence: Pick<
    CalendarOccurrence,
    "display_start_date" | "display_end_date_exclusive"
  >,
  date: string,
): CalendarSpanPosition | null {
  const start = occurrence.display_start_date;
  const end = occurrence.display_end_date_exclusive;
  if (date < start || date >= end) return null;
  const finalDate = addCalendarDays(end, -1);
  if (date === start && date === finalDate) return "single";
  if (date === start) return "start";
  if (date === finalDate) return "end";
  return "middle";
}

export function formatOccurrenceTime(
  occurrence: Pick<
    CalendarOccurrence,
    "all_day" | "display_start" | "display_end"
  >,
  format: CalendarTimeFormat,
): string {
  if (occurrence.all_day) return "All day";
  const start = formatCalendarClock(occurrence.display_start, format);
  const end = occurrence.display_end
    ? formatCalendarClock(occurrence.display_end, format)
    : "";
  return end ? `${start}–${end}` : start;
}

export function formatOccurrenceTimeForDate(
  occurrence: Pick<
    CalendarOccurrence,
    | "all_day"
    | "display_start"
    | "display_end"
    | "display_start_date"
    | "display_end_date_exclusive"
  >,
  date: string,
  format: CalendarTimeFormat,
): string {
  const span = calendarOccurrenceSpan(occurrence, date);
  if (span === null || span === "single")
    return formatOccurrenceTime(occurrence, format);
  if (occurrence.all_day) {
    if (span === "start") return "Starts · All day";
    if (span === "end") return "Ends · All day";
    return "Continues · All day";
  }
  if (span === "start")
    return `${formatCalendarClock(occurrence.display_start, format)} · continues`;
  if (span === "end")
    return `Continues · until ${formatCalendarClock(occurrence.display_end, format)}`;
  return "Continues · all day";
}

export function formatCalendarDate(
  date: string,
  style: "short" | "long" | "weekday" = "long",
): string {
  const options: Intl.DateTimeFormatOptions =
    style === "short"
      ? { day: "numeric", month: "short" }
      : style === "weekday"
        ? { day: "numeric", month: "short", weekday: "short" }
        : { day: "numeric", month: "long", year: "numeric" };
  return new Intl.DateTimeFormat(undefined, {
    ...options,
    timeZone: "UTC",
  }).format(parseDate(date));
}

export function groupCalendarItems(
  occurrences: CalendarOccurrence[],
  layers: CalendarLayerItem[],
  range?: CalendarDateRange,
): Record<string, CalendarGroupedItem[]> {
  const days: Record<string, CalendarGroupedItem[]> = {};
  const seen = new Set<string>();
  const seenLayers = new Set<string>();
  const add = (date: string, item: CalendarGroupedItem) => {
    (days[date] ??= []).push(item);
  };
  for (const occurrence of occurrences) {
    const identity = `${occurrence.event_id}:${occurrence.original_occurrence_key}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const firstDate = range
      ? occurrence.display_start_date < range.start
        ? range.start
        : occurrence.display_start_date
      : occurrence.display_start_date;
    const finalExclusive = range
      ? occurrence.display_end_date_exclusive > range.end
        ? range.end
        : occurrence.display_end_date_exclusive
      : addCalendarDays(firstDate, 1);
    for (
      let date = firstDate;
      date < finalExclusive;
      date = addCalendarDays(date, 1)
    ) {
      add(date, {
        key: `event:${identity}:${date}`,
        kind: "event",
        date,
        value: occurrence,
      });
    }
  }
  for (const item of layers) {
    if (range && (item.date < range.start || item.date >= range.end)) continue;
    const identity = `${item.layer}:${item.id}:${item.date}`;
    if (seenLayers.has(identity)) continue;
    seenLayers.add(identity);
    add(item.date, {
      key: `layer:${item.layer}:${item.id}`,
      kind: "layer",
      date: item.date,
      value: item,
    });
  }
  for (const items of Object.values(days))
    items.sort((a, b) => {
      const aTime = a.kind === "event" ? a.value.display_start : a.date;
      const bTime = b.kind === "event" ? b.value.display_start : b.date;
      return (
        aTime.localeCompare(bTime) || a.value.title.localeCompare(b.value.title)
      );
    });
  return days;
}

function uniqueGroupedItems(
  grouped: Record<string, CalendarGroupedItem[]>,
): CalendarGroupedItem[] {
  const items: CalendarGroupedItem[] = [];
  const seen = new Set<string>();
  for (const dayItems of Object.values(grouped)) {
    for (const item of dayItems) {
      const identity =
        item.kind === "event"
          ? `event:${item.value.event_id}:${item.value.original_occurrence_key}`
          : `layer:${item.value.layer}:${item.value.id}:${item.value.date}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      items.push(item);
    }
  }
  return items;
}

function sortCalendarItems(items: CalendarPresentedItem[]): void {
  items.sort((a, b) => {
    const aTime = a.kind === "event" ? a.value.display_start : a.date;
    const bTime = b.kind === "event" ? b.value.display_start : b.date;
    return (
      aTime.localeCompare(bTime) || a.value.title.localeCompare(b.value.title)
    );
  });
}

export function calendarItemsForDate(
  grouped: Record<string, CalendarGroupedItem[]>,
  date: string,
): CalendarPresentedItem[] {
  const items: CalendarPresentedItem[] = [];
  for (const item of uniqueGroupedItems(grouped)) {
    if (item.kind === "layer") {
      if (item.value.date === date)
        items.push({ ...item, date, span: "single" });
      continue;
    }
    const span = calendarOccurrenceSpan(item.value, date);
    if (span) items.push({ ...item, date, span });
  }
  sortCalendarItems(items);
  return items;
}

export function calendarAgendaItems(
  grouped: Record<string, CalendarGroupedItem[]>,
  range: CalendarDateRange,
): Record<string, CalendarPresentedItem[]> {
  const days: Record<string, CalendarPresentedItem[]> = {};
  for (const item of uniqueGroupedItems(grouped)) {
    let date: string;
    let span: CalendarSpanPosition;
    if (item.kind === "layer") {
      date = item.value.date;
      span = "single";
    } else {
      date =
        item.value.display_start_date < range.start
          ? range.start
          : item.value.display_start_date;
      const derivedSpan = calendarOccurrenceSpan(item.value, date);
      if (!derivedSpan) continue;
      span = derivedSpan;
    }
    if (date < range.start || date >= range.end) continue;
    (days[date] ??= []).push({ ...item, date, span });
  }
  for (const items of Object.values(days)) sortCalendarItems(items);
  return days;
}

export function sanitizeCalendarFilter<T extends CalendarFilter>(
  filter: T,
  _activeMemberIds: string[],
): T {
  void _activeMemberIds;
  // Deliberately retain now-inactive opaque IDs. Removing the last selected member
  // would silently widen the query to Everyone. The UI labels these as unavailable.
  return {
    ...filter,
    member_ids: [...new Set(filter.member_ids)],
    layers: [...new Set(filter.layers)],
    scopes: [...new Set(filter.scopes)],
    tags: [...new Set(filter.tags)],
    statuses: [...new Set(filter.statuses)],
    busy_modes: [...new Set(filter.busy_modes)],
  };
}

export function operationId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 12);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}
