import type { FamilyModule, NotificationItem } from "../../../api/models";
import type { AppTab } from "../../../navigation/types";
export type RelatedNavigationContext = {
  eventId?: string;
  originalOccurrenceKey?: string;
  requestId?: string;
};
export type RelatedDestination = { tab: AppTab; context?: RelatedNavigationContext };

export type CalendarInboxMetadata = {
  notificationId: number;
  link:
    | { kind: "calendar_home" }
    | { kind: "calendar_event"; eventId: string; originalOccurrenceKey?: string }
    | { kind: "calendar_request"; requestId: string };
  reminder?: { id: string; expiresAt: string; series: boolean };
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export function calendarInboxMetadata(item: NotificationItem): CalendarInboxMetadata | null {
  if (item.module_key !== "calendar" || !record(item)) return null;
  const metadata = item.link_metadata;
  if (!record(metadata) || !exactKeys(metadata, ["notification_id", "module_key", "link", "reminder"])) return null;
  if (metadata.notification_id !== item.id || metadata.module_key !== "calendar" || !record(metadata.link)) return null;
  const target = metadata.link;
  let link: CalendarInboxMetadata["link"];
  if (target.kind === "calendar_home" && exactKeys(target, ["kind"])) link = { kind: "calendar_home" };
  else if (target.kind === "calendar_event" && typeof target.event_id === "string" && target.event_id.length > 0 && exactKeys(target, ["kind", "event_id", "original_occurrence_key"])) {
    if (target.original_occurrence_key !== undefined && typeof target.original_occurrence_key !== "string") return null;
    link = { kind: "calendar_event", eventId: target.event_id, ...(typeof target.original_occurrence_key === "string" ? { originalOccurrenceKey: target.original_occurrence_key } : {}) };
  } else if (target.kind === "calendar_request" && typeof target.request_id === "string" && target.request_id.length > 0 && exactKeys(target, ["kind", "request_id"])) link = { kind: "calendar_request", requestId: target.request_id };
  else return null;
  if (metadata.reminder === undefined) return { notificationId: item.id, link };
  const reminder = metadata.reminder;
  if (!record(reminder) || !exactKeys(reminder, ["id", "expires_at", "series"]) || typeof reminder.id !== "string" || !reminder.id || typeof reminder.expires_at !== "string" || typeof reminder.series !== "boolean") return null;
  return { notificationId: item.id, link, reminder: { id: reminder.id, expiresAt: reminder.expires_at, series: reminder.series } };
}

// Server-fetched inbox links are still untrusted. Never navigate provider URLs.
export function relatedTab(item: NotificationItem, modules: FamilyModule[], parent: boolean): RelatedDestination | null {
  if (!modules.some((module) => module.key === item.module_key)) return null;
  if (item.module_key === "calendar") {
    const metadata = calendarInboxMetadata(item);
    if (!metadata) return null;
    if (metadata.link.kind === "calendar_home") return { tab: "calendar" };
    if (metadata.link.kind === "calendar_event") return { tab: "calendar", context: { eventId: metadata.link.eventId, originalOccurrenceKey: metadata.link.originalOccurrenceKey } };
    return { tab: "calendar", context: { requestId: metadata.link.requestId } };
  }
  if (typeof item.link_url !== "string") return null;
  const path = item.link_url.split(/[?#]/)[0];
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (item.module_key === "chores") {
    if (!parent) return path === "/chore/child/today" ? { tab: "today" } : null;
    const destinations: Record<string, AppTab> = {
      "/chore/board": "review", "/chore/parent/dashboard": "home",
      "/chore/parent/chores": "chores", "/chore/parent/children": "children",
      "/chore/parent/reports": "money",
    };
    return destinations[path] ? { tab: destinations[path]! } : null;
  }
  if (parent && item.module_key === "homeschool" && path === "/homeschool") return { tab: "homeschool" };
  if (parent && item.module_key === "recipes" && path === "/recipes") return { tab: "recipes" };
  return null;
}
