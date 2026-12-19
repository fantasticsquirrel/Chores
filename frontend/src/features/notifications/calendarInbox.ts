import type { NotificationItem } from "../../api";

export type CalendarInboxReminder = {
  id: string;
  expiresAt: string;
  series: boolean;
};

type CalendarInboxLink =
  | { kind: "calendar_home" }
  | {
      kind: "calendar_event";
      event_id: string;
      original_occurrence_key?: string;
    }
  | { kind: "calendar_request"; request_id: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isOpaqueId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function calendarLink(value: unknown): CalendarInboxLink | null {
  if (!isRecord(value) || typeof value.kind !== "string") return null;
  if (value.kind === "calendar_home")
    return hasOnlyKeys(value, ["kind"]) ? { kind: "calendar_home" } : null;
  if (value.kind === "calendar_event" && isOpaqueId(value.event_id)) {
    if (!hasOnlyKeys(value, ["kind", "event_id", "original_occurrence_key"]))
      return null;
    if (
      value.original_occurrence_key !== undefined &&
      !isOpaqueId(value.original_occurrence_key)
    )
      return null;
    return {
      kind: "calendar_event",
      event_id: value.event_id,
      ...(value.original_occurrence_key
        ? { original_occurrence_key: value.original_occurrence_key }
        : {}),
    };
  }
  if (
    value.kind === "calendar_request" &&
    isOpaqueId(value.request_id) &&
    hasOnlyKeys(value, ["kind", "request_id"])
  )
    return { kind: "calendar_request", request_id: value.request_id };
  return null;
}

function calendarMetadata(item: NotificationItem): {
  link: CalendarInboxLink | null;
  reminder: unknown;
} | null {
  const metadata: unknown = item.link_metadata;
  if (
    item.module_key !== "calendar" ||
    !isRecord(metadata) ||
    !hasOnlyKeys(metadata, [
      "notification_id",
      "module_key",
      "link",
      "reminder",
    ]) ||
    metadata.notification_id !== item.id ||
    metadata.module_key !== "calendar"
  )
    return null;
  if (metadata.link === null)
    return { link: null, reminder: metadata.reminder };
  const link = calendarLink(metadata.link);
  return link ? { link, reminder: metadata.reminder } : null;
}

export function calendarInboxTarget(item: NotificationItem): string | null {
  const metadata = calendarMetadata(item);
  if (!metadata?.link) return null;
  if (metadata.link.kind === "calendar_home") return "/calendar";
  const query = new URLSearchParams();
  if (metadata.link.kind === "calendar_event") {
    query.set("event", metadata.link.event_id);
    if (metadata.link.original_occurrence_key)
      query.set("occurrence", metadata.link.original_occurrence_key);
  } else {
    query.set("request", metadata.link.request_id);
  }
  return `/calendar?${query.toString()}`;
}

export function authorizedInboxTarget(item: NotificationItem): string | null {
  if (item.module_key === "calendar") return calendarInboxTarget(item);
  if (!item.link_url.startsWith("/") || item.link_url.startsWith("//"))
    return null;
  return item.link_url.startsWith("/chore/")
    ? item.link_url.slice("/chore".length)
    : item.link_url;
}

export function calendarReminderFromNotification(
  item: NotificationItem,
  now = new Date(),
): CalendarInboxReminder | null {
  const metadata = calendarMetadata(item);
  if (!metadata || metadata.link?.kind !== "calendar_event") return null;
  const reminder = metadata.reminder;
  if (
    !isRecord(reminder) ||
    !hasOnlyKeys(reminder, ["id", "expires_at", "series"]) ||
    !isOpaqueId(reminder.id) ||
    typeof reminder.expires_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(
      reminder.expires_at,
    ) ||
    typeof reminder.series !== "boolean"
  )
    return null;
  const expiry = Date.parse(reminder.expires_at);
  if (!Number.isFinite(expiry) || expiry <= now.getTime()) return null;
  return {
    id: reminder.id,
    expiresAt: reminder.expires_at,
    series: reminder.series,
  };
}

export function notificationLandingId(search: string): number | null {
  const values = new URLSearchParams(search).getAll("notification");
  if (values.length !== 1) return null;
  const raw = values[0];
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && String(id) === raw ? id : null;
}

export function notificationLandingStateId(value: unknown): number | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ["notificationId"])) return null;
  const id = value.notificationId;
  return Number.isSafeInteger(id) && Number(id) > 0 ? Number(id) : null;
}

export function snoozeUntil(
  now: Date,
  minutes: number,
  expiresAt: string,
): string | null {
  if (!Number.isInteger(minutes) || minutes <= 0) return null;
  const until = now.getTime() + minutes * 60_000;
  const expiry = Date.parse(expiresAt);
  return Number.isFinite(expiry) && until < expiry
    ? new Date(until).toISOString()
    : null;
}

export function customSnoozeUntil(
  localValue: string,
  now: Date,
  expiresAt: string,
): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localValue)) return null;
  const until = new Date(localValue).getTime();
  const expiry = Date.parse(expiresAt);
  return Number.isFinite(until) &&
    Number.isFinite(expiry) &&
    until > now.getTime() &&
    until < expiry
    ? new Date(until).toISOString()
    : null;
}
