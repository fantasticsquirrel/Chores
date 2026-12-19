import type {
  CalendarAttendanceBackref,
  CalendarLayerItem,
  CalendarOccurrence,
  CalendarRequest,
} from "@family-manager/family-api/models/calendar";

import { attendanceNavigationFromHref } from "../../homeschool/lib/attendanceNavigation";

export type CalendarExternalNavigation =
  | {
      kind: "attendance";
      childId: string;
      date: string;
      eventId?: string;
      returnOccurrenceKey?: string;
      href?: string;
    }
  | { kind: "chore"; date?: string; childId?: number; href?: string }
  | { kind: "inbox"; requestId?: string }
  | {
      kind: "calendar";
      eventId?: string;
      originalOccurrenceKey?: string;
      date?: string;
    };

export type CalendarNavigationIntent = Extract<
  CalendarExternalNavigation,
  { kind: "calendar" }
> & { requestId?: string };

export function pendingCalendarRequestCount(
  requests: CalendarRequest[],
): number {
  return requests.filter(
    (request) =>
      request.state === "pending" || request.state === "changes_requested",
  ).length;
}

export function attendanceIntent(
  occurrence: CalendarOccurrence,
  backref: CalendarAttendanceBackref,
): CalendarExternalNavigation | null {
  if (!backref.can_view) return null;
  return {
    kind: "attendance",
    childId: backref.child_id,
    date: backref.date,
    eventId: occurrence.event_id,
    returnOccurrenceKey: occurrence.original_occurrence_key,
    href: backref.href,
  };
}

export function layerIntent(
  item: CalendarLayerItem,
): CalendarExternalNavigation | null {
  if (item.layer === "chores")
    return { kind: "chore", date: item.date, href: item.href };
  if (item.layer !== "attendance") return null;
  const attendance = attendanceNavigationFromHref({
    date: item.date,
    href: item.href,
  });
  return attendance === null
    ? null
    : {
        kind: "attendance",
        childId: String(attendance.childId),
        date: attendance.date,
        href: item.href,
      };
}
