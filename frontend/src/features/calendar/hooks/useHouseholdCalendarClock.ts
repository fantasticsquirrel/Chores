import { useEffect, useMemo, useState } from "react";

import { householdClock } from "../lib/calendarBoard";

const MINUTE_MS = 60_000;

function clockFor(now: Date, timezone: string | null) {
  if (!timezone) return null;
  try {
    return householdClock(now, timezone);
  } catch {
    return null;
  }
}

function nextMinuteDelay(now: Date): number {
  return MINUTE_MS - (now.getTime() % MINUTE_MS) + 10;
}

export function useHouseholdCalendarClock(timezone: string | null) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!timezone) return;
    let timer: number | null = null;
    let active = true;

    const clearTimer = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    const tick = () => {
      if (!active) return;
      clearTimer();
      const current = new Date();
      setNow(current);
      if (document.visibilityState === "visible") {
        timer = window.setTimeout(tick, nextMinuteDelay(current));
      }
    };
    const wake = () => {
      if (document.visibilityState === "visible") tick();
      else clearTimer();
    };

    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", wake);
    wake();
    return () => {
      active = false;
      clearTimer();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, [timezone]);

  return {
    clock: useMemo(() => clockFor(now, timezone), [now, timezone]),
    now,
  };
}
