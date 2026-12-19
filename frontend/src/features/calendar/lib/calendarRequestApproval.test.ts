import type { CalendarRequest } from "@family-manager/family-api";
import { describe, expect, it } from "vitest";

import {
  availabilityForCalendarRequest,
  eventWriteForCalendarRequest,
} from "./calendarRequestApproval";

const request: CalendarRequest = {
  id: "request-1",
  version: 2,
  kind: "promote_event",
  state: "pending",
  requester_member: {
    id: "child-sam",
    display_name: "Sam",
    accent: "#456789",
  },
  source_event_id: "personal-event",
  source_event_version: 4,
  original_occurrence_key: "personal-event@2026-12-20T15:00",
  recurrence_scope: "occurrence",
  proposal: {
    title: "Skating",
    time: {
      all_day: false,
      start: "2026-12-20T15:00",
      end: "2026-12-20T16:00",
      timezone: "Europe/Berlin",
    },
    requested_scope: "selected",
    suggested_member_ids: ["parent-alex"],
    needs_ride: true,
    recurrence: {
      frequency: "weekly",
      interval: 1,
      weekdays: ["SU"],
      month_days: [],
      months: [],
      end: { kind: "never" },
      nonexistent_time: "skip",
      ambiguous_time: "earlier",
      short_month: "skip",
      leap_day: "leap_years_only",
      excluded_dates: [],
      additional_dates: [],
    },
    private_fields_present: false,
  },
  created_at: "2026-12-19T10:00:00Z",
  updated_at: "2026-12-19T10:00:00Z",
  expires_at: "2026-12-21T10:00:00Z",
  allowed_actions: ["view", "decide"],
};

describe("calendar request approval availability", () => {
  it("previews the exact parent publication candidate and source exclusion", () => {
    const base = eventWriteForCalendarRequest(request);
    const event = {
      ...base,
      participants: base.participants.map((participant) =>
        participant.member_id === "parent-alex"
          ? { ...participant, role: "driver" as const }
          : participant,
      ),
      transport_legs: [
        {
          driver_member_id: "parent-alex",
          kind: "dropoff" as const,
          start: "2026-12-20T14:30",
          end: "2026-12-20T14:50",
          timezone: "Europe/Berlin",
          resource_ids: ["car-1"],
        },
      ],
      resource_reservations: [
        {
          resource_id: "rink-1",
          start: "2026-12-20T15:15",
          end: "2026-12-20T15:45",
          timezone: "Europe/Berlin",
        },
      ],
    };
    const input = availabilityForCalendarRequest(request, event);

    expect(event.recurrence).toBeNull();
    expect(input.exclude).toEqual({
      event_id: "personal-event",
      expected_version: 4,
      original_occurrence_key: "personal-event@2026-12-20T15:00",
    });
    expect(input.driver_member_ids).toEqual(["parent-alex"]);
    expect(input.resource_ids).toEqual(["rink-1", "car-1"]);
    expect(input.proposed_candidate).toEqual({
      time: event.time,
      busy_mode: "busy",
      transport_legs: event.transport_legs,
      resource_reservations: event.resource_reservations,
    });
  });
});
