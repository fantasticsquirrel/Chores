import AsyncStorage from "@react-native-async-storage/async-storage";
import type {
  CalendarViewMode,
  SavedCalendarView,
} from "@family-manager/family-api/models/calendar";
import { useEffect, useRef, useState } from "react";
import { Dimensions } from "react-native";

import { todayDateString } from "../../../utils/date";
import type {
  CalendarTimeFormat,
  CalendarWeekStart,
} from "../lib/calendarPresentation";
import type { CalendarNavigationIntent } from "../lib/calendarScreenNavigation";

const MODES: CalendarViewMode[] = ["today", "day", "week", "month", "agenda"];

export function useCalendarScreenState({
  actorKey,
  householdToday,
  initialIntent,
  parent,
}: {
  actorKey: string;
  householdToday: string | null;
  initialIntent?: CalendarNavigationIntent | null;
  parent: boolean;
}) {
  const deviceToday = todayDateString();
  const initialDate = initialIntent?.date ?? deviceToday;
  const preferenceKey = `calendar-native:${actorKey.split(":", 2).join(":")}`;
  const [anchorState, setAnchorState] = useState(initialDate);
  const [selectedDateState, setSelectedDateState] = useState(initialDate);
  const [followingToday, setFollowingToday] = useState(!initialIntent?.date);
  const [mode, setMode] = useState<CalendarViewMode>(() => {
    const defaultMode =
      Dimensions.get("window").width >= 760 && parent ? "week" : "today";
    return initialIntent?.date && defaultMode === "today" ? "day" : defaultMode;
  });
  const [weekStart, setWeekStart] = useState<CalendarWeekStart>("SU");
  const [timeFormat, setTimeFormat] = useState<CalendarTimeFormat>("12h");
  const [preferencesActor, setPreferencesActor] = useState<string | null>(null);
  const intentDateRef = useRef(initialIntent?.date);
  intentDateRef.current = initialIntent?.date;
  const today = householdToday ?? deviceToday;
  const anchor =
    followingToday && householdToday ? householdToday : anchorState;
  const selectedDate =
    followingToday && householdToday ? householdToday : selectedDateState;

  useEffect(() => {
    let current = true;
    const explicitDate = intentDateRef.current;
    const fallback = explicitDate ?? todayDateString();
    setAnchorState(fallback);
    setSelectedDateState(fallback);
    setFollowingToday(!explicitDate);
    const defaultMode =
      Dimensions.get("window").width >= 760 && parent ? "week" : "today";
    setMode(explicitDate && defaultMode === "today" ? "day" : defaultMode);
    setWeekStart("SU");
    setTimeFormat("12h");
    setPreferencesActor(null);
    void AsyncStorage.getItem(preferenceKey).then((value) => {
      if (!current) return;
      if (value) {
        try {
          const saved = JSON.parse(value) as {
            mode?: CalendarViewMode;
            weekStart?: CalendarWeekStart;
            timeFormat?: CalendarTimeFormat;
          };
          if (saved.mode && MODES.includes(saved.mode))
            setMode(
              explicitDate && saved.mode === "today" ? "day" : saved.mode,
            );
          if (saved.weekStart === "MO" || saved.weekStart === "SU")
            setWeekStart(saved.weekStart);
          if (saved.timeFormat === "12h" || saved.timeFormat === "24h")
            setTimeFormat(saved.timeFormat);
        } catch {
          // Invalid device preferences safely fall back to defaults.
        }
      }
      setPreferencesActor(actorKey);
    });
    return () => {
      current = false;
    };
  }, [actorKey, parent, preferenceKey]);

  useEffect(() => {
    if (preferencesActor !== actorKey) return;
    void AsyncStorage.setItem(
      preferenceKey,
      JSON.stringify({ mode, weekStart, timeFormat }),
    ).catch(() => undefined);
  }, [actorKey, mode, preferenceKey, preferencesActor, timeFormat, weekStart]);

  useEffect(() => {
    if (!initialIntent?.date) return;
    setFollowingToday(false);
    setMode((current) => (current === "today" ? "day" : current));
    setAnchorState(initialIntent.date);
    setSelectedDateState(initialIntent.date);
  }, [initialIntent?.date]);

  useEffect(() => {
    if (!followingToday || !householdToday) return;
    setAnchorState(householdToday);
    setSelectedDateState(householdToday);
  }, [followingToday, householdToday]);

  function goToToday() {
    setFollowingToday(true);
    setAnchorState(today);
    setSelectedDateState(today);
  }
  function chooseMode(next: CalendarViewMode) {
    setMode(next);
    if (next === "today") goToToday();
    else setSelectedDateState(anchor);
  }
  function changeDate(
    date: string,
    fromTodayMode: boolean,
    followToday: boolean,
  ) {
    if (followToday) {
      goToToday();
      return;
    }
    setFollowingToday(false);
    if (fromTodayMode) setMode("day");
    setAnchorState(date);
    setSelectedDateState(date);
  }
  function selectDate(date: string) {
    setFollowingToday(false);
    setSelectedDateState(date);
    if (mode === "month" && date.slice(0, 7) !== anchor.slice(0, 7))
      setAnchorState(date);
  }
  function applyViewPreferences(view: SavedCalendarView) {
    setMode(view.mode);
    setWeekStart(view.week_start);
    setTimeFormat(view.time_format);
  }

  return {
    anchor,
    applyViewPreferences,
    changeDate,
    chooseMode,
    goToToday,
    mode,
    selectDate,
    selectedDate,
    setTimeFormat,
    setWeekStart,
    timeFormat,
    today,
    weekStart,
  };
}
