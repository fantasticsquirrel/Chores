import type { CalendarOccurrence } from "@family-manager/family-api";

import { isAttendanceDate } from "./attendance";

const CHILD_ID = /^[1-9]\d*$/;

function normalizedChildId(value: string | null): string | null {
  if (!value || !CHILD_ID.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? String(parsed) : null;
}

export function attendanceViewTarget(
  date: string,
  childId: string,
): string | null {
  const child = normalizedChildId(childId);
  if (!isAttendanceDate(date) || child === null) return null;
  const query = new URLSearchParams({
    attendance: date,
    child,
    mode: "view",
  });
  return `/homeschool?${query.toString()}`;
}

export function safeCalendarReturnTarget(value: string | null): string | null {
  if (!value?.startsWith("/calendar") || value.startsWith("//")) return null;
  try {
    const url = new URL(value, "https://family-manager.invalid");
    return url.origin === "https://family-manager.invalid" &&
      url.pathname === "/calendar"
      ? `${url.pathname}${url.search}${url.hash}`
      : null;
  } catch {
    return null;
  }
}

export function attendanceTargetFromHref({
  href,
  date,
  childId,
  returnTo,
}: {
  href: string | null | undefined;
  date: string;
  childId?: string;
  returnTo?: string | null;
}): string | null {
  if (
    !href?.startsWith("/") ||
    href.startsWith("//") ||
    !isAttendanceDate(date)
  ) {
    return null;
  }
  try {
    const url = new URL(href, "https://family-manager.invalid");
    if (
      url.origin !== "https://family-manager.invalid" ||
      !["/homeschool", "/chore/homeschool"].includes(url.pathname) ||
      url.searchParams.get("attendance") !== date
    ) {
      return null;
    }
    const routedChild = normalizedChildId(url.searchParams.get("child"));
    const expectedChild =
      childId === undefined ? routedChild : normalizedChildId(childId);
    if (routedChild === null || expectedChild !== routedChild) return null;

    const next = new URLSearchParams({ attendance: date, child: routedChild });
    const safeReturn = safeCalendarReturnTarget(returnTo ?? null);
    if (safeReturn) next.set("return", safeReturn);
    return `/homeschool?${next.toString()}`;
  } catch {
    return null;
  }
}

export type AttendancePlan = {
  occurrence: CalendarOccurrence;
  target: string;
};

export function attendancePlansForDate(
  occurrences: CalendarOccurrence[],
  childId: string,
  date: string,
): AttendancePlan[] {
  const returnTarget = attendanceViewTarget(date, childId);
  if (returnTarget === null) return [];
  const plans = new Map<string, AttendancePlan>();
  for (const occurrence of occurrences) {
    if (
      occurrence.status === "cancelled" ||
      occurrence.status === "deleted" ||
      occurrence.event_id === "" ||
      occurrence.original_occurrence_key === ""
    ) {
      continue;
    }
    const authorized = occurrence.school_link?.attendance_backrefs.some(
      (backref) =>
        backref.can_view &&
        backref.child_id === childId &&
        backref.date === date &&
        attendanceTargetFromHref({
          href: backref.href,
          date,
          childId,
        }) !== null,
    );
    if (!authorized) continue;
    const key = `${occurrence.event_id}\u0000${occurrence.original_occurrence_key}`;
    if (plans.has(key)) continue;
    const query = new URLSearchParams({
      event: occurrence.event_id,
      occurrence: occurrence.original_occurrence_key,
      return: returnTarget,
    });
    plans.set(key, {
      occurrence,
      target: `/calendar?${query.toString()}`,
    });
  }
  return [...plans.values()];
}
