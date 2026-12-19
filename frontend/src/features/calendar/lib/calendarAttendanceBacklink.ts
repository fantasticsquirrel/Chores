import type { CalendarOccurrence } from "@family-manager/family-api";

import { attendanceTargetFromHref } from "../../homeschool/lib/attendanceNavigation";

const LOCAL_ORIGIN = "https://family-manager.invalid";
const RETURN_PARAMETERS = new Set(["attendance", "child", "mode"]);

type CalendarAttendanceBacklinkInput = {
  rawTarget: string | null;
  occurrences: CalendarOccurrence[];
  hasHomeschoolAccess: boolean;
  role: string;
  viewerChildId: number | null | undefined;
};

type ParsedAttendanceTarget = {
  childId: string;
  date: string;
  target: string;
};

function parseAttendanceReturnTarget(
  value: string | null,
): ParsedAttendanceTarget | null {
  if (!value?.startsWith("/") || value.startsWith("//")) return null;
  try {
    const url = new URL(value, LOCAL_ORIGIN);
    if (
      url.origin !== LOCAL_ORIGIN ||
      !["/homeschool", "/chore/homeschool"].includes(url.pathname) ||
      url.hash !== ""
    ) {
      return null;
    }
    const parameterNames = [...url.searchParams.keys()];
    if (
      parameterNames.length !== RETURN_PARAMETERS.size ||
      parameterNames.some(
        (name) =>
          !RETURN_PARAMETERS.has(name) ||
          url.searchParams.getAll(name).length !== 1,
      ) ||
      url.searchParams.get("mode") !== "view"
    ) {
      return null;
    }
    const date = url.searchParams.get("attendance") ?? "";
    const childId = url.searchParams.get("child") ?? "";
    const trustedTarget = attendanceTargetFromHref({
      href: `${url.pathname}${url.search}`,
      date,
      childId,
    });
    if (trustedTarget === null) return null;
    const query = new URLSearchParams({
      attendance: date,
      child: childId,
      mode: "view",
    });
    return { childId, date, target: `/homeschool?${query.toString()}` };
  } catch {
    return null;
  }
}

function occurrenceAuthorizesAttendance(
  occurrence: CalendarOccurrence,
  date: string,
  childId: string,
): boolean {
  return (
    occurrence.school_link?.attendance_backrefs.some(
      (backref) =>
        backref.can_view &&
        backref.date === date &&
        backref.child_id === childId &&
        attendanceTargetFromHref({
          href: backref.href,
          date,
          childId,
        }) !== null,
    ) === true
  );
}

export function calendarAttendanceBacklink({
  rawTarget,
  occurrences,
  hasHomeschoolAccess,
  role,
  viewerChildId,
}: CalendarAttendanceBacklinkInput): string | null {
  if (!hasHomeschoolAccess) return null;
  const parsed = parseAttendanceReturnTarget(rawTarget);
  if (parsed === null) return null;
  if (role === "CHILD" && String(viewerChildId ?? "") !== parsed.childId) {
    return null;
  }
  if (!["PARENT_ADMIN", "PARENT", "CHILD"].includes(role)) return null;
  return occurrences.some((occurrence) =>
    occurrenceAuthorizesAttendance(occurrence, parsed.date, parsed.childId),
  )
    ? parsed.target
    : null;
}
