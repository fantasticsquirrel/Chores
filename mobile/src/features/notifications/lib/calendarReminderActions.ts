import type { NotificationItem } from "../../../api/models";
import { calendarInboxMetadata } from "./relatedTab";

const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;

export type AvailableCalendarReminder = {
  id: string;
  expiresAt: string;
  series: boolean;
};

export function availableCalendarReminder(
  item: NotificationItem,
  now = Date.now(),
): AvailableCalendarReminder | null {
  const metadata = calendarInboxMetadata(item);
  const reminder =
    metadata?.link.kind === "calendar_event" ? metadata.reminder : undefined;
  if (!reminder || !UTC_INSTANT.test(reminder.expiresAt)) return null;
  const expiry = Date.parse(reminder.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= now) return null;
  return reminder;
}

export function snoozeUntil(
  minutes: number,
  expiresAt: string,
  now = Date.now(),
): string | null {
  const until = now + minutes * 60_000;
  return Number.isInteger(minutes) &&
    minutes > 0 &&
    until < Date.parse(expiresAt)
    ? new Date(until).toISOString()
    : null;
}

export function customSnoozeUntil(
  value: string,
  expiresAt: string,
  now = Date.now(),
): string | null {
  if (!UTC_INSTANT.test(value)) return null;
  const until = Date.parse(value);
  return Number.isFinite(until) && until > now && until < Date.parse(expiresAt)
    ? new Date(until).toISOString()
    : null;
}
