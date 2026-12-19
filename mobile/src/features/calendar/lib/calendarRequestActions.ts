import type {
  CalendarAvailabilityRequest,
  CalendarAvailabilityResponse,
  CalendarRequest,
  EventWrite,
} from "@family-manager/family-api/models/calendar";

import { ApiClientError } from "../../../api/client";

export type RequestConflictChallenge = {
  token: string;
  conflicts: CalendarAvailabilityResponse["conflicts"];
  alternatives: CalendarAvailabilityResponse["alternatives"];
};

const unique = (values: string[]) => [...new Set(values)];

export function eventWriteForRequest(
  request: CalendarRequest,
  changes: Partial<Pick<EventWrite, "title" | "time" | "description">> = {},
): EventWrite {
  const memberIds = unique([
    request.requester_member.id,
    ...request.proposal.suggested_member_ids,
  ]);
  return {
    title: changes.title ?? request.proposal.title,
    scope: request.proposal.requested_scope,
    time: changes.time ?? request.proposal.time,
    viewer_member_ids:
      request.proposal.requested_scope === "selected" ? memberIds : [],
    participants: memberIds.map((member_id) => ({
      member_id,
      role: "required",
    })),
    guests: [],
    description: changes.description ?? request.proposal.public_description,
    tags: [],
    busy_mode: "busy",
    recurrence:
      request.recurrence_scope === "occurrence"
        ? null
        : (request.proposal.recurrence ?? null),
    transport_legs: [],
    resource_reservations: [],
    reminder_rules: [],
    screen_publication: { mode: "hidden" },
    school_link: null,
    source_links: [],
  };
}

function addDays(value: string, days = 1): string {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function durationMinutes(event: EventWrite): number {
  const start = new Date(
    event.time.all_day ? `${event.time.start}T00:00:00Z` : event.time.start,
  ).getTime();
  const end = new Date(
    event.time.all_day ? `${event.time.end}T00:00:00Z` : event.time.end,
  ).getTime();
  return Math.max(1, Math.round((end - start) / 60_000));
}

export function availabilityForRequest(
  request: CalendarRequest,
  event: EventWrite,
): CalendarAvailabilityRequest {
  const intervalStarts = [
    event.time.start,
    ...event.transport_legs.map(({ start }) => start),
    ...event.resource_reservations.map(({ start }) => start),
  ];
  const intervalEnds = [
    event.time.end,
    ...event.transport_legs.map(({ end }) => end),
    ...event.resource_reservations.map(({ end }) => end),
  ];
  const legDrivers = new Set(
    event.transport_legs.map(({ driver_member_id }) => driver_member_id),
  );
  const windowStart = intervalStarts
    .map((value) => value.slice(0, 10))
    .sort()[0];
  const latestEnd = intervalEnds
    .map((value) => value.slice(0, 10))
    .sort()
    .at(-1)!;
  const windowEnd = event.recurrence
    ? addDays(windowStart, 90)
    : event.time.all_day && latestEnd === event.time.end
      ? latestEnd
      : addDays(latestEnd);
  return {
    required_member_ids: unique(
      event.participants
        .filter(
          ({ member_id, role }) =>
            role !== "optional" &&
            role !== "follower" &&
            !(role === "driver" && legDrivers.has(member_id)),
        )
        .map(({ member_id }) => member_id),
    ),
    optional_member_ids: unique(
      event.participants
        .filter(({ role }) => role === "optional")
        .map(({ member_id }) => member_id),
    ),
    resource_ids: unique(
      event.resource_reservations
        .map(({ resource_id }) => resource_id)
        .concat(
          event.transport_legs.flatMap(({ resource_ids }) => resource_ids),
        ),
    ),
    driver_member_ids: [...legDrivers],
    duration_minutes: Math.max(5, Math.min(durationMinutes(event), 10_080)),
    window_start: windowStart,
    window_end: windowEnd,
    timezone: event.time.timezone,
    earliest_local_time: event.time.all_day
      ? "00:00"
      : event.time.start.slice(11, 16),
    latest_local_time: event.time.all_day
      ? "23:59"
      : event.time.end.slice(11, 16),
    preferred_weekdays: [],
    step_minutes: 15,
    buffer_before_minutes: 0,
    buffer_after_minutes: 0,
    ...(request.source_event_id && request.source_event_version
      ? {
          exclude: {
            event_id: request.source_event_id,
            original_occurrence_key: request.original_occurrence_key,
            expected_version: request.source_event_version,
          },
        }
      : {}),
    ...(event.recurrence ? { recurrence: event.recurrence } : {}),
    proposed_candidate: {
      time: event.time,
      busy_mode: event.busy_mode,
      transport_legs: event.transport_legs,
      resource_reservations: event.resource_reservations,
    },
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function isConflict(
  value: unknown,
): value is CalendarAvailabilityResponse["conflicts"][number] {
  const item = record(value);
  return Boolean(
    item &&
    (item.subject_kind === "member" || item.subject_kind === "resource") &&
    typeof item.start === "string" &&
    typeof item.end === "string" &&
    typeof item.timezone === "string" &&
    typeof item.severity === "string" &&
    typeof item.reason === "string" &&
    typeof item.label === "string",
  );
}

function isAlternative(
  value: unknown,
): value is CalendarAvailabilityResponse["alternatives"][number] {
  const item = record(value);
  return Boolean(
    item &&
    typeof item.start === "string" &&
    typeof item.end === "string" &&
    typeof item.timezone === "string" &&
    typeof item.optional_clash_count === "number" &&
    typeof item.travel_pressure === "number" &&
    Array.isArray(item.conflicts) &&
    item.conflicts.every(isConflict),
  );
}

export function conflictChallenge(
  error: unknown,
): RequestConflictChallenge | null {
  if (
    !(error instanceof ApiClientError) ||
    (error.code !== "conflict_ack_required" &&
      error.code !== "conflict_changed")
  )
    return null;
  const body = record(error.data);
  const details = record(body?.error);
  const token = details?.conflict_token;
  if (typeof token !== "string" || token.length === 0) return null;
  return {
    token,
    conflicts: Array.isArray(details?.conflicts)
      ? details.conflicts.filter(isConflict)
      : [],
    alternatives: Array.isArray(details?.alternatives)
      ? details.alternatives.filter(isAlternative)
      : [],
  };
}
