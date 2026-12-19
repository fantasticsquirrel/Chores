import { useEffect, useMemo, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";

import { householdCalendarClock } from "../lib/calendarClock";

const MINUTE_MS = 60_000;

function nextMinuteDelay(now: Date): number {
  return MINUTE_MS - (now.getTime() % MINUTE_MS) + 10;
}

export function useHouseholdCalendarClock(
  timezone: string | null,
  authorized: boolean,
) {
  const [now, setNow] = useState(() => new Date());
  const [active, setActive] = useState(
    authorized && AppState.currentState === "active",
  );

  useEffect(() => {
    if (!authorized || !timezone) {
      setActive(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let mounted = true;
    const clearTimer = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const tick = () => {
      if (!mounted) return;
      clearTimer();
      const current = new Date();
      setNow(current);
      timer = setTimeout(tick, nextMinuteDelay(current));
    };
    const handleAppState = (state: AppStateStatus) => {
      const foreground = state === "active";
      setActive(foreground);
      if (foreground) tick();
      else clearTimer();
    };
    const subscription = AppState.addEventListener("change", handleAppState);
    handleAppState(AppState.currentState);
    return () => {
      mounted = false;
      clearTimer();
      subscription.remove();
    };
  }, [authorized, timezone]);

  return {
    active,
    clock: useMemo(
      () =>
        authorized && timezone ? householdCalendarClock(now, timezone) : null,
      [authorized, now, timezone],
    ),
    now,
  };
}
