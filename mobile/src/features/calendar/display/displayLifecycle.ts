import type { CalendarDisplayFeed } from "@family-manager/family-api/models/calendar";

export function createDisplayChallenge(): string {
  if (!globalThis.crypto?.getRandomValues)
    throw new Error("Secure pairing is unavailable on this device.");
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const chunk =
      ((bytes[index] ?? 0) << 16) |
      ((bytes[index + 1] ?? 0) << 8) |
      (bytes[index + 2] ?? 0);
    encoded += alphabet[(chunk >> 18) & 63] ?? "";
    encoded += alphabet[(chunk >> 12) & 63] ?? "";
    if (index + 1 < bytes.length) encoded += alphabet[(chunk >> 6) & 63] ?? "";
    if (index + 2 < bytes.length) encoded += alphabet[chunk & 63] ?? "";
  }
  return encoded;
}

export function displayFeedIsValid(
  feed: CalendarDisplayFeed,
  now = Date.now(),
): boolean {
  return (
    now <
    Math.min(
      new Date(feed.valid_until).getTime(),
      new Date(feed.credential_expires_at).getTime(),
    )
  );
}

export function isDisplayAppActive(state: string | null | undefined): boolean {
  return state !== "background" && state !== "inactive";
}
import { ApiClientError } from "../../../api/client";
import { addCalendarDays } from "../lib/calendarPresentation";
import { householdClock } from "./calendarDisplayModel";

export const DISPLAY_BOUNDARY_REFRESH_LIMIT_MS = 10_000;

export function authorizationFailed(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.status === 401 ||
      error.status === 403 ||
      error.code === "device_revoked" ||
      error.code === "not_authenticated" ||
      error.code === "forbidden")
  );
}

export function displayMetadataFailed(error: unknown): boolean {
  return (
    error instanceof ApiClientError && error.code === "invalid_display_metadata"
  );
}

export function isHouseholdMidnightBoundary(
  feed: CalendarDisplayFeed,
  deadline: number,
): boolean {
  if (Date.parse(feed.valid_until) !== deadline) return false;
  return (
    householdClock(new Date(deadline - 1), feed.timezone).date ===
      feed.household_date &&
    householdClock(new Date(deadline), feed.timezone).date ===
      addCalendarDays(feed.household_date, 1)
  );
}
