import type {
  AvailabilityInput,
  AvailabilityResponse,
  CalendarRequest,
  EventWrite,
} from "@family-manager/family-api";

import { ApiClientError } from "../../../api";
import { addCalendarDays } from "./calendarDate";

export type CalendarRequestDecision =
  | "approve"
  | "edit_and_approve"
  | "suggest_change"
  | "decline";

export type CalendarConflictReview = {
  requestId: string;
  requestVersion: number;
  decision: "approve" | "edit_and_approve";
  publishedEvent?: EventWrite;
  decisionNote?: string;
  token: string;
  conflicts: AvailabilityResponse["conflicts"];
  alternatives: AvailabilityResponse["alternatives"];
};

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function eventWriteForCalendarRequest(
  request: CalendarRequest,
): EventWrite {
  const memberIds = unique([
    request.requester_member.id,
    ...request.proposal.suggested_member_ids,
  ]);
  return {
    title: request.proposal.title,
    scope: request.proposal.requested_scope,
    time: request.proposal.time,
    viewer_member_ids:
      request.proposal.requested_scope === "selected" ? memberIds : [],
    participants: memberIds.map((member_id) => ({
      member_id,
      role: "required",
    })),
    guests: [],
    description: request.proposal.public_description,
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

function durationMinutes(event: EventWrite): number {
  if (event.time.all_day) {
    const start = new Date(`${event.time.start}T00:00:00Z`).getTime();
    const end = new Date(`${event.time.end}T00:00:00Z`).getTime();
    return Math.max(1, Math.round((end - start) / 60_000));
  }
  return Math.max(
    1,
    Math.round(
      (new Date(event.time.end).getTime() -
        new Date(event.time.start).getTime()) /
        60_000,
    ),
  );
}

export function availabilityForCalendarRequest(
  request: CalendarRequest,
  event: EventWrite,
): AvailabilityInput {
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
    ? addCalendarDays(windowStart, 90)
    : event.time.all_day && latestEnd === event.time.end
      ? latestEnd
      : addCalendarDays(latestEnd, 1);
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

type Conflict = AvailabilityResponse["conflicts"][number];
type Alternative = AvailabilityResponse["alternatives"][number];

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function isConflict(value: unknown): value is Conflict {
  const item = record(value);
  return Boolean(
    item &&
    ["member", "resource"].includes(String(item.subject_kind)) &&
    typeof item.start === "string" &&
    typeof item.end === "string" &&
    typeof item.timezone === "string" &&
    ["blocking", "warning", "unknown"].includes(String(item.severity)) &&
    typeof item.reason === "string" &&
    typeof item.label === "string",
  );
}

function isAlternative(value: unknown): value is Alternative {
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

export function conflictChallengeFromError(
  error: unknown,
): Pick<CalendarConflictReview, "token" | "conflicts" | "alternatives"> | null {
  if (
    !(error instanceof ApiClientError) ||
    !["conflict_ack_required", "conflict_changed"].includes(error.code ?? "")
  ) {
    return null;
  }
  const body = record(error.data);
  const details = record(body?.error);
  const token = details?.conflict_token;
  if (typeof token !== "string" || token.length === 0) return null;
  const conflicts = Array.isArray(details?.conflicts)
    ? details.conflicts.filter(isConflict)
    : [];
  const alternatives = Array.isArray(details?.alternatives)
    ? details.alternatives.filter(isAlternative)
    : [];
  return { token, conflicts, alternatives };
}
