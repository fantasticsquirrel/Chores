import type { CalendarDisplayFeed } from "@family-manager/family-api";

import { addCalendarDays } from "../lib/calendarDate";
import { zonedClock } from "./displayTime";

export const DISPLAY_BOUNDARY_REFRESH_LIMIT_MS = 10_000;

export function isHouseholdMidnightBoundary(
  feed: CalendarDisplayFeed,
  deadline: number,
): boolean {
  if (Date.parse(feed.valid_until) !== deadline) return false;
  const before = zonedClock(new Date(deadline - 1), feed.timezone).date;
  const after = zonedClock(new Date(deadline), feed.timezone).date;
  return (
    before === feed.household_date &&
    after === addCalendarDays(feed.household_date, 1)
  );
}
