import type {
  CalendarOccurrence,
  CalendarViewMode,
} from "@family-manager/family-api";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { SetURLSearchParams } from "react-router-dom";
import { todayCalendarDate } from "../lib/calendarDate";
import {
  CALENDAR_VIEW_MODES,
  initialCalendarView,
  readCalendarDevicePreferences,
} from "../lib/calendarPageHelpers";

type Context = {
  householdToday: string | null;
  role: string;
  searchParams: URLSearchParams;
  userId?: number;
  setSearchParams: SetURLSearchParams;
  setSearchResults: Dispatch<SetStateAction<CalendarOccurrence[] | null>>;
};

export function useCalendarNavigation(context: Context) {
  const { householdToday, role, searchParams, userId } = context;
  const { setSearchParams, setSearchResults } = context;
  const preferences = readCalendarDevicePreferences(userId);
  const queryMode = searchParams.get("view");
  const initialMode =
    queryMode && CALENDAR_VIEW_MODES.includes(queryMode as CalendarViewMode)
      ? (queryMode as CalendarViewMode)
      : (preferences?.mode ?? initialCalendarView(role));
  const queryDate = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get("date") ?? "")
    ? searchParams.get("date")!
    : null;
  const explicitDateRef = useRef(queryDate);
  const initialAnchor = explicitDateRef.current ?? todayCalendarDate();
  const initialFollowToday = explicitDateRef.current === null;
  const [anchorState, setStoredAnchor] = useState(initialAnchor);
  const [followingToday, setFollowingToday] = useState(initialFollowToday);
  const [mode, setModeState] = useState(initialMode);
  const [weekStart, setWeekStart] = useState<"SU" | "MO">(
    preferences?.weekStart ?? "SU",
  );
  const [timeFormat, setTimeFormat] = useState<"12h" | "24h">(
    preferences?.timeFormat ?? "12h",
  );
  const actorRef = useRef(userId);
  const syncedToday = useRef<string | null>(null);
  const anchor =
    followingToday && householdToday ? householdToday : anchorState;

  const updateRoute = useCallback(
    (date: string, view: CalendarViewMode): void => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("date", date);
          next.set("view", view);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  useEffect(() => {
    if (actorRef.current === userId) return;
    actorRef.current = userId;
    syncedToday.current = null;
    setStoredAnchor(initialAnchor);
    setFollowingToday(initialFollowToday);
    setModeState(initialMode);
    setWeekStart(preferences?.weekStart ?? "SU");
    setTimeFormat(preferences?.timeFormat ?? "12h");
    setSearchResults(null);
  }, [
    initialAnchor,
    initialFollowToday,
    initialMode,
    preferences?.timeFormat,
    preferences?.weekStart,
    setSearchResults,
    userId,
  ]);

  useEffect(() => {
    if (
      !followingToday ||
      !householdToday ||
      syncedToday.current === householdToday
    )
      return;
    syncedToday.current = householdToday;
    setStoredAnchor(householdToday);
    updateRoute(householdToday, mode);
  }, [followingToday, householdToday, mode, updateRoute]);

  useEffect(() => {
    if (!userId) return;
    localStorage.setItem(
      `family-manager.calendar.${userId}`,
      JSON.stringify({ mode, anchor, weekStart, timeFormat }),
    );
  }, [anchor, mode, timeFormat, userId, weekStart]);

  function setMode(next: CalendarViewMode): void {
    setModeState(next);
    if (next === "today") {
      const date = householdToday ?? anchor;
      syncedToday.current = householdToday;
      setFollowingToday(true);
      setStoredAnchor(date);
      updateRoute(date, next);
    } else updateRoute(anchor, next);
    setSearchResults(null);
  }
  function setAnchor(next: string): void {
    syncedToday.current = null;
    setFollowingToday(false);
    setStoredAnchor(next);
    updateRoute(next, mode);
    setSearchResults(null);
  }
  const setAnchorState: Dispatch<SetStateAction<string>> = (next) => {
    syncedToday.current = null;
    setFollowingToday(false);
    setStoredAnchor(next);
  };
  function goToToday(): void {
    const date = householdToday ?? anchor;
    syncedToday.current = householdToday;
    setFollowingToday(true);
    setStoredAnchor(date);
    updateRoute(date, mode);
    setSearchResults(null);
  }
  return {
    anchor,
    goToToday,
    mode,
    setAnchor,
    setAnchorState,
    setMode,
    setModeState,
    setTimeFormat,
    setWeekStart,
    timeFormat,
    updateRoute,
    weekStart,
  };
}
