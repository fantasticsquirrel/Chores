import type { CalendarOccurrence } from "@family-manager/family-api";
import type {
  Child,
  HomeschoolAttendance,
  HomeschoolSemester,
} from "../../../api";
import { apiClient } from "../../../api";
import { useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

import {
  buildMonthGrid,
  todayISO,
  toYearMonth,
} from "../../../pages/homeschool/dateUtils";
import { isAttendanceDate } from "../lib/attendance";
import { safeCalendarReturnTarget } from "../lib/attendanceNavigation";

const MAX_CALENDAR_PAGES = 20;

function verifyCalendarPage({
  end,
  response,
  start,
  timezone,
  terminal,
}: {
  end: string;
  response: Awaited<ReturnType<typeof apiClient.calendarRange>>;
  start: string;
  timezone: string;
  terminal: boolean;
}): void {
  const eventSummaries = response.source_summaries.filter(
    ({ layer }) => layer === "events",
  );
  if (
    response.coverage.complete !== terminal ||
    response.coverage.start !== start ||
    response.coverage.end !== end ||
    response.coverage.timezone !== timezone ||
    eventSummaries.length !== 1 ||
    eventSummaries[0]?.status !== (terminal ? "complete" : "partial") ||
    eventSummaries[0]?.count !== response.occurrences.length
  ) {
    throw new Error("Invalid Calendar coverage");
  }
}

type HomeschoolCalendarData = {
  attendanceRecords: HomeschoolAttendance[];
  children: Child[];
  error: string | null;
  loading: boolean;
  semesters: HomeschoolSemester[];
};

export function useAttendanceCalendarNavigation({
  data,
  householdId,
  moduleKeys,
}: {
  data: HomeschoolCalendarData;
  householdId: number | null;
  moduleKeys: string[];
}) {
  const [calendarYearMonth, setCalendarYearMonth] = useState(
    toYearMonth(todayISO()),
  );
  const [calendarChildId, setCalendarChildId] = useState("");
  const [plannedOccurrences, setPlannedOccurrences] = useState<
    CalendarOccurrence[]
  >([]);
  const [loadedPlanningContext, setLoadedPlanningContext] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const requestedDate = searchParams.get("attendance");
  const requestedChild = searchParams.get("child");
  const requestedMode = searchParams.get("mode");
  const hasAttendanceHandoff =
    requestedDate !== null || requestedChild !== null || requestedMode !== null;
  const requestedActiveChild = data.children.find(
    (child) => child.active && String(child.id) === requestedChild,
  );
  const focusedDate =
    isAttendanceDate(requestedDate) &&
    requestedActiveChild !== undefined &&
    (requestedMode === null || requestedMode === "view")
      ? requestedDate
      : null;
  const editorDate = requestedMode === null ? focusedDate : null;
  const planningContext = `${householdId ?? ""}:${calendarChildId}:${calendarYearMonth}`;

  function nextAttendanceQuery(
    date: string,
    childId: string,
    mode?: "view",
  ): URLSearchParams {
    const next = new URLSearchParams({ attendance: date, child: childId });
    if (mode) next.set("mode", mode);
    const safeReturn = safeCalendarReturnTarget(searchParams.get("return"));
    if (safeReturn) next.set("return", safeReturn);
    return next;
  }

  function setSelectedDate(date: string | null): void {
    setSearchParams(
      (previous) => {
        if (date === null) {
          const next = new URLSearchParams(previous);
          next.delete("attendance");
          next.delete("child");
          next.delete("mode");
          return next;
        }
        return nextAttendanceQuery(date, calendarChildId);
      },
      { replace: date === null },
    );
  }

  function closeEditor(): void {
    if (focusedDate === null || requestedActiveChild === undefined) {
      setSelectedDate(null);
      return;
    }
    setSearchParams(
      nextAttendanceQuery(
        focusedDate,
        requestedActiveChild.id.toString(),
        "view",
      ),
      { replace: true },
    );
  }

  const previousHousehold = useRef(householdId);
  useEffect(() => {
    if (
      previousHousehold.current !== null &&
      previousHousehold.current !== householdId
    ) {
      setCalendarChildId("");
      setCalendarYearMonth(toYearMonth(todayISO()));
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete("attendance");
          next.delete("child");
          next.delete("mode");
          next.delete("return");
          return next;
        },
        { replace: true },
      );
    }
    previousHousehold.current = householdId;
  }, [householdId, setSearchParams]);

  const initializedSelection = useRef<number | null>(null);
  useEffect(() => {
    if (data.loading || data.error || householdId === null) return;
    const initial = initializedSelection.current !== householdId;
    initializedSelection.current = householdId;
    setCalendarChildId((current) => {
      if (hasAttendanceHandoff) {
        return focusedDate === null
          ? ""
          : (requestedActiveChild?.id.toString() ?? "");
      }
      if (current === "" && !initial) return "";
      return data.children.some(
        (child) => child.active && child.id.toString() === current,
      )
        ? current
        : (data.children.find((child) => child.active)?.id.toString() ?? "");
    });
  }, [
    data.children,
    data.error,
    data.loading,
    focusedDate,
    hasAttendanceHandoff,
    householdId,
    requestedActiveChild,
  ]);

  useEffect(() => {
    setPlannedOccurrences([]);
    setLoadedPlanningContext("");
    if (
      !moduleKeys.includes("calendar") ||
      data.loading ||
      calendarChildId === ""
    )
      return;
    const cells = buildMonthGrid(calendarYearMonth);
    const start = cells[0]?.iso;
    const last = cells.at(-1)?.iso;
    if (!start || !last) return;
    const endValue = new Date(`${last}T12:00:00`);
    endValue.setDate(endValue.getDate() + 1);
    const end = `${endValue.getFullYear()}-${String(endValue.getMonth() + 1).padStart(2, "0")}-${String(endValue.getDate()).padStart(2, "0")}`;
    let active = true;
    void (async () => {
      try {
        const roster = await apiClient.calendarMembers();
        if (!active) return;
        const occurrences: CalendarOccurrence[] = [];
        const occurrenceKeys = new Set<string>();
        const cursors = new Set<string>();
        let cursor: string | undefined;
        let complete = false;
        for (let page = 0; page < MAX_CALENDAR_PAGES; page += 1) {
          const response = await apiClient.calendarRange({
            start,
            end,
            timezone: roster.timezone,
            cursor,
            limit: 500,
            filter: {
              member_ids: [],
              member_match: "any",
              include_visible_to: false,
              layers: ["events"],
              scopes: [],
              tags: [],
              statuses: [],
              busy_modes: [],
              homeschool_only: true,
              show_completed_chores: false,
            },
          });
          if (!active) return;
          const nextCursor = response.next_cursor;
          if (nextCursor !== null && typeof nextCursor !== "string")
            throw new Error("Missing Calendar cursor");
          const terminal = nextCursor === null;
          if (
            !terminal &&
            (nextCursor.trim() === "" || cursors.has(nextCursor))
          )
            throw new Error("Invalid Calendar cursor");
          verifyCalendarPage({
            end,
            response,
            start,
            timezone: roster.timezone,
            terminal,
          });
          for (const occurrence of response.occurrences) {
            const key = `${occurrence.event_id}\u0000${occurrence.original_occurrence_key}`;
            if (occurrenceKeys.has(key))
              throw new Error("Duplicate occurrence");
            occurrenceKeys.add(key);
            occurrences.push(occurrence);
          }
          if (nextCursor === null) {
            complete = true;
            break;
          }
          cursors.add(nextCursor);
          cursor = nextCursor;
        }
        if (!complete) throw new Error("Incomplete Calendar range");
        if (active) {
          setPlannedOccurrences(occurrences);
          setLoadedPlanningContext(planningContext);
        }
      } catch {
        if (active) setPlannedOccurrences([]);
      }
    })();
    return () => {
      active = false;
    };
  }, [
    calendarChildId,
    calendarYearMonth,
    data.loading,
    householdId,
    moduleKeys,
    planningContext,
  ]);

  const initializedMonth = useRef("");
  useEffect(() => {
    if (data.loading || data.error) return;
    if (focusedDate !== null) {
      setCalendarYearMonth(toYearMonth(focusedDate));
      return;
    }
    const context = `${householdId}:${calendarChildId}`;
    if (initializedMonth.current === context) return;
    initializedMonth.current = context;
    const selectedChild =
      calendarChildId ||
      (!hasAttendanceHandoff
        ? data.children.find((child) => child.active)?.id.toString()
        : "") ||
      "";
    const recent = data.attendanceRecords
      .filter(
        (record) =>
          selectedChild !== "" && record.child_id === Number(selectedChild),
      )
      .sort((a, b) => b.date.localeCompare(a.date));
    const preferredDate = recent[0]?.date ?? data.semesters[0]?.start_date;
    if (preferredDate !== undefined)
      setCalendarYearMonth(toYearMonth(preferredDate));
  }, [
    calendarChildId,
    data.attendanceRecords,
    data.children,
    data.error,
    data.loading,
    data.semesters,
    focusedDate,
    hasAttendanceHandoff,
    householdId,
  ]);

  return {
    calendarChildId,
    calendarYearMonth,
    closeEditor,
    editorDate,
    focusedDate,
    locationKey: location.key,
    plannedOccurrences:
      !data.loading &&
      moduleKeys.includes("calendar") &&
      loadedPlanningContext === planningContext
        ? plannedOccurrences
        : [],
    returnTarget: safeCalendarReturnTarget(searchParams.get("return")),
    setCalendarChildId,
    setCalendarYearMonth,
    setSelectedDate,
  };
}
