import type { CalendarRequest } from "@family-manager/family-api/models/calendar";
import { describe, expect, it } from "vitest";

import { ApiClientError } from "../../../api/client";
import {
  availabilityForRequest,
  conflictChallenge,
  eventWriteForRequest,
} from "./calendarRequestActions";

const request: CalendarRequest = {
  id: "request-1",
  version: 2,
  kind: "promote_event",
  state: "pending",
  requester_member: { id: "child:sam", display_name: "Sam", accent: "#456" },
  source_event_id: "event-private",
  source_event_version: 4,
  original_occurrence_key: "event-private@2026-12-20T15:00",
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
    suggested_member_ids: ["parent:jo", "child:sam"],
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
    private_fields_present: true,
  },
  created_at: "2026-12-18T10:00:00Z",
  updated_at: "2026-12-18T10:00:00Z",
  expires_at: "2026-12-20T15:00:00Z",
  allowed_actions: ["view", "decide"],
};

describe("calendar request actions", () => {
  it("publishes the requester once and excludes the exact source occurrence", () => {
    const event = eventWriteForRequest(request);
    expect(event.participants).toEqual([
      { member_id: "child:sam", role: "required" },
      { member_id: "parent:jo", role: "required" },
    ]);
    expect(event.viewer_member_ids).toEqual(["child:sam", "parent:jo"]);
    expect(event.recurrence).toBeNull();
    const availability = availabilityForRequest(request, event);
    expect(availability.exclude).toEqual({
      event_id: "event-private",
      original_occurrence_key: "event-private@2026-12-20T15:00",
      expected_version: 4,
    });
    expect(availability.proposed_candidate).toEqual({
      time: event.time,
      busy_mode: "busy",
      transport_legs: [],
      resource_reservations: [],
    });
  });

  it("accepts only a structured current conflict challenge", () => {
    const challenge = conflictChallenge(
      new ApiClientError(409, "Review conflict", {
        error: {
          code: "conflict_ack_required",
          message: "Review conflict",
          conflict_token: "signed-token",
          conflicts: [
            {
              subject_kind: "resource",
              start: "2026-12-20T15:00",
              end: "2026-12-20T16:00",
              timezone: "Europe/Berlin",
              severity: "blocking",
              reason: "resource_reserved",
              label: "Family car is reserved",
            },
          ],
        },
      }),
    );
    expect(challenge?.token).toBe("signed-token");
    expect(challenge?.conflicts[0]?.label).toBe("Family car is reserved");
  });
});
