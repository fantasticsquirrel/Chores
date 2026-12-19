import type {
  CalendarAvailabilityRequest,
  CalendarAvailabilityResponse,
  EventWrite,
} from "@family-manager/family-api/models";

import {
  datePart,
  durationMinutes,
  type CalendarEditorDraft,
} from "./editorState";

type Exclusion = CalendarAvailabilityRequest["exclude"];

const unique = (values: string[]) => [...new Set(values)];

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function availabilityRequestForEvent(
  draft: CalendarEditorDraft,
  event: EventWrite,
  exclude?: Exclusion,
  ownMemberId?: string,
): CalendarAvailabilityRequest {
  const candidate = ownMemberId
    ? {
        ...event,
        participants: [{ member_id: ownMemberId, role: "required" as const }],
        transport_legs: [],
        resource_reservations: [],
      }
    : event;
  const legDrivers = new Set(
    candidate.transport_legs.map(({ driver_member_id }) => driver_member_id),
  );
  const starts = [
    candidate.time.start,
    ...candidate.transport_legs.map(({ start }) => start),
    ...candidate.resource_reservations.map(({ start }) => start),
  ];
  const ends = [
    candidate.time.end,
    ...candidate.transport_legs.map(({ end }) => end),
    ...candidate.resource_reservations.map(({ end }) => end),
  ];
  const windowStart = starts.map(datePart).sort()[0];
  const latestEnd = ends.map(datePart).sort().at(-1) ?? windowStart;
  const windowEnd = candidate.recurrence
    ? addDays(windowStart, 90)
    : candidate.time.all_day && latestEnd === candidate.time.end
      ? latestEnd
      : addDays(latestEnd, 1);
  return {
    required_member_ids: unique(
      candidate.participants
        .filter(
          ({ member_id, role }) =>
            role !== "optional" &&
            role !== "follower" &&
            !(role === "driver" && legDrivers.has(member_id)),
        )
        .map(({ member_id }) => member_id),
    ),
    optional_member_ids: unique(
      candidate.participants
        .filter(({ role }) => role === "optional" || role === "follower")
        .map(({ member_id }) => member_id),
    ),
    resource_ids: unique([
      ...candidate.resource_reservations.map(({ resource_id }) => resource_id),
      ...candidate.transport_legs.flatMap(({ resource_ids }) => resource_ids),
    ]),
    driver_member_ids: [...legDrivers],
    duration_minutes: Math.max(5, Math.min(durationMinutes(draft), 10_080)),
    window_start: windowStart,
    window_end: windowEnd,
    timezone: candidate.time.timezone,
    earliest_local_time: "06:00",
    latest_local_time: "22:00",
    preferred_weekdays: candidate.recurrence?.weekdays ?? [],
    step_minutes: 15,
    buffer_before_minutes: 0,
    buffer_after_minutes: 0,
    ...(exclude ? { exclude } : {}),
    ...(candidate.recurrence ? { recurrence: candidate.recurrence } : {}),
    proposed_candidate: {
      time: candidate.time,
      busy_mode: candidate.busy_mode,
      transport_legs: candidate.transport_legs,
      resource_reservations: candidate.resource_reservations,
    },
  };
}

export function availabilityReviewKey(
  inputSignature: string | null,
  response: CalendarAvailabilityResponse | null,
): string | null {
  if (!response) return null;
  return JSON.stringify({
    inputSignature,
    conflicts: response.conflicts,
    horizon: response.checked_horizon,
  });
}

export function availabilitySaveReviewError(
  inputSignature: string,
  response: CalendarAvailabilityResponse,
  acknowledgedReviewKey: string | null,
): string | null {
  if (!response.checked_horizon.complete)
    return "Availability coverage is incomplete. Retry before saving.";
  if (response.conflicts.some(({ severity }) => severity === "unknown"))
    return "Availability is unavailable for part of this event. Retry before saving.";
  const needsAcknowledgement = response.conflicts.some(
    ({ severity }) => severity === "blocking" || severity === "warning",
  );
  if (!needsAcknowledgement) return null;
  if (!response.conflict_acknowledgement_token)
    return "Conflicts were found but cannot be acknowledged safely. Retry before saving.";
  if (acknowledgedReviewKey === availabilityReviewKey(inputSignature, response))
    return null;
  return response.conflicts.some(({ severity }) => severity === "blocking")
    ? "Review and acknowledge the blocking overlap for the current event before saving."
    : "Review and acknowledge the availability warning before saving.";
}
