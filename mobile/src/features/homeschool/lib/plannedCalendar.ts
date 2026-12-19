import type { CalendarOccurrence } from "@family-manager/family-api/models/calendar";

import { buildMonthGrid } from "./dates";
import { attendanceNavigationFromHref } from "./attendanceNavigation";

const NUMERIC_CHILD_ID = /^[1-9]\d*$/;

export type HomeschoolPlannedEvent = {
  childId: number;
  date: string;
  eventId: string;
  originalOccurrenceKey: string;
  title: string;
};

export function homeschoolCalendarGridRange(yearMonth: string): {
  start: string;
  end: string;
} | null {
  const cells = buildMonthGrid(yearMonth);
  const start = cells[0]?.iso;
  const last = cells.at(-1)?.iso;
  if (!start || !last) return null;
  const endDate = new Date(`${last}T00:00:00Z`);
  if (!Number.isFinite(endDate.getTime())) return null;
  endDate.setUTCDate(endDate.getUTCDate() + 1);
  return { start, end: endDate.toISOString().slice(0, 10) };
}

export function occurrenceIdentity(
  occurrence: Pick<CalendarOccurrence, "event_id" | "original_occurrence_key">,
): string {
  return `${occurrence.event_id}\u0000${occurrence.original_occurrence_key}`;
}

export function plannedEventsForStudent({
  childId,
  end,
  occurrences,
  start,
}: {
  childId: string;
  end: string;
  occurrences: CalendarOccurrence[];
  start: string;
}): HomeschoolPlannedEvent[] {
  if (!NUMERIC_CHILD_ID.test(childId)) return [];
  const plans = new Map<string, HomeschoolPlannedEvent>();

  for (const occurrence of occurrences) {
    if (occurrence.status === "cancelled" || occurrence.status === "deleted")
      continue;
    const matchingBackrefs =
      occurrence.school_link?.attendance_backrefs.filter(
        (backref) =>
          backref.can_view &&
          backref.child_id === childId &&
          backref.date >= start &&
          backref.date < end,
      ) ?? [];
    if (matchingBackrefs.length === 0) continue;
    if (
      occurrence.event_id.trim() === "" ||
      occurrence.original_occurrence_key.trim() === "" ||
      occurrence.title.trim() === ""
    )
      throw new Error("Incomplete planned Calendar occurrence");

    for (const backref of matchingBackrefs) {
      const routed = attendanceNavigationFromHref({
        date: backref.date,
        href: backref.href,
      });
      if (routed?.childId.toString() !== childId) continue;
      const key = `${occurrenceIdentity(occurrence)}\u0000${backref.date}`;
      plans.set(key, {
        childId: routed.childId,
        date: backref.date,
        eventId: occurrence.event_id,
        originalOccurrenceKey: occurrence.original_occurrence_key,
        title: occurrence.title,
      });
    }
  }

  return [...plans.values()].sort(
    (left, right) =>
      left.date.localeCompare(right.date) ||
      left.title.localeCompare(right.title),
  );
}
