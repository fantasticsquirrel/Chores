import type {
  AvailabilityInput,
  CalendarMember,
  EventWrite,
} from "@family-manager/family-api";

import { addCalendarDays, type EditorState } from "./editorState";
import type { CalendarEditorContext } from "./types";

function localMinutes(time: EventWrite["time"]): number {
  const start = time.all_day ? `${time.start}T00:00` : time.start;
  const end = time.all_day ? `${time.end}T00:00` : time.end;
  const [startDate, startTime] = start.split("T");
  const [endDate, endTime] = end.split("T");
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const [sh, smin] = startTime.split(":").map(Number);
  const [eh, emin] = endTime.split(":").map(Number);
  return Math.max(
    1,
    Math.round(
      (Date.UTC(ey, em - 1, ed, eh, emin) -
        Date.UTC(sy, sm - 1, sd, sh, smin)) /
        60000,
    ),
  );
}

function exactWindow(
  state: EditorState,
  event: EventWrite,
): Pick<AvailabilityInput, "window_start" | "window_end"> {
  const starts = [
    event.time.start,
    ...event.transport_legs.map(({ start }) => start),
    ...event.resource_reservations.map(({ start }) => start),
  ];
  const ends = [
    event.time.end,
    ...event.transport_legs.map(({ end }) => end),
    ...event.resource_reservations.map(({ end }) => end),
  ];
  const exactStart = starts.map((value) => value.slice(0, 10)).sort()[0];
  const latestEnd =
    ends
      .map((value) => value.slice(0, 10))
      .sort()
      .at(-1) ?? exactStart;
  const exactEnd =
    event.time.all_day && latestEnd === event.time.end
      ? latestEnd
      : addCalendarDays(latestEnd, 1);
  const recurrenceEnd = event.recurrence
    ? addCalendarDays(exactStart, 90)
    : exactEnd;
  const desiredStart = [state.searchStart, exactStart].sort()[0];
  const desiredEnd = [state.searchEnd, exactEnd, recurrenceEnd].sort().at(-1)!;
  const spanDays =
    (Date.parse(`${desiredEnd}T12:00:00Z`) -
      Date.parse(`${desiredStart}T12:00:00Z`)) /
    86_400_000;
  if (spanDays > 90) {
    return { window_start: exactStart, window_end: recurrenceEnd };
  }
  return {
    window_start: desiredStart,
    window_end: desiredEnd,
  };
}

export function availabilityInputForEvent(
  state: EditorState,
  context: CalendarEditorContext,
  event: EventWrite,
  ownMemberId?: string,
): AvailabilityInput {
  const candidate = ownMemberId
    ? {
        ...event,
        participants: [{ member_id: ownMemberId, role: "required" as const }],
        transport_legs: [],
        resource_reservations: [],
      }
    : event;
  const legDriverIds = new Set(
    candidate.transport_legs.map(({ driver_member_id }) => driver_member_id),
  );
  const required_member_ids = candidate.participants
    .filter(
      ({ member_id, role }) =>
        role !== "optional" &&
        role !== "follower" &&
        !(role === "driver" && legDriverIds.has(member_id)),
    )
    .map(({ member_id }) => member_id);
  const optional_member_ids = candidate.participants
    .filter(({ role }) => role === "optional" || role === "follower")
    .map(({ member_id }) => member_id);
  const resource_ids = [
    ...new Set([
      ...candidate.resource_reservations.map(({ resource_id }) => resource_id),
      ...candidate.transport_legs.flatMap(({ resource_ids }) => resource_ids),
    ]),
  ];
  const driver_member_ids = [...legDriverIds];
  const time = candidate.time;
  return {
    required_member_ids: [...new Set(required_member_ids)],
    optional_member_ids: [...new Set(optional_member_ids)],
    resource_ids,
    driver_member_ids,
    duration_minutes: Math.max(5, Math.min(localMinutes(time), 10_080)),
    ...exactWindow(state, candidate),
    timezone: time.timezone,
    earliest_local_time: state.earliestTime,
    latest_local_time: state.latestTime,
    preferred_weekdays: state.preferredWeekdays,
    step_minutes: 15,
    buffer_before_minutes: state.bufferBefore,
    buffer_after_minutes: state.bufferAfter,
    ...(context.event
      ? {
          exclude: {
            event_id: context.event.id,
            expected_version: context.event.version,
            ...(context.occurrence
              ? {
                  original_occurrence_key:
                    context.occurrence.original_occurrence_key,
                }
              : {}),
          },
        }
      : {}),
    ...(candidate.recurrence ? { recurrence: candidate.recurrence } : {}),
    proposed_candidate: {
      time,
      busy_mode: candidate.busy_mode,
      transport_legs: candidate.transport_legs,
      resource_reservations: candidate.resource_reservations,
    },
  };
}

export function availabilityReviewKey(
  inputSignature: string,
  response: {
    conflicts: unknown;
    conflict_acknowledgement_token?: string;
    checked_horizon: unknown;
  },
): string {
  return JSON.stringify({
    inputSignature,
    conflicts: response.conflicts,
    horizon: response.checked_horizon,
  });
}

export function memberLabel(members: CalendarMember[], id?: string): string {
  if (!id) return "Private schedule";
  return (
    members.find((member) => member.id === id)?.display_name ??
    "Private schedule"
  );
}
