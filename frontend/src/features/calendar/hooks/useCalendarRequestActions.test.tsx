import type { CalendarRequest } from "@family-manager/family-api";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiClientError, apiClient } from "../../../api";
import { useCalendarRequestActions } from "./useCalendarRequestActions";

const request: CalendarRequest = {
  id: "request-1",
  version: 3,
  kind: "promote_event",
  state: "pending",
  requester_member: {
    id: "child-sam",
    display_name: "Sam",
    accent: "#456789",
  },
  source_event_id: "private-series",
  source_event_version: 7,
  original_occurrence_key: "2027-01-08T14:00",
  recurrence_scope: "occurrence",
  proposal: {
    title: "Practice",
    time: {
      all_day: false,
      start: "2027-01-08T14:00",
      end: "2027-01-08T15:00",
      timezone: "Europe/Berlin",
    },
    requested_scope: "selected",
    suggested_member_ids: ["parent-alex"],
    needs_ride: false,
    recurrence: {
      frequency: "weekly",
      interval: 1,
      weekdays: ["FR"],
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
  created_at: "2027-01-01T10:00:00Z",
  updated_at: "2027-01-01T10:00:00Z",
  expires_at: "2027-01-08T13:00:00Z",
  allowed_actions: ["view", "decide"],
};

function context() {
  return {
    canParentManage: true,
    canWrite: true,
    loadRange: vi.fn().mockResolvedValue(undefined),
    loadSidebar: vi.fn().mockResolvedValue(undefined),
    refreshModuleAccess: vi.fn().mockResolvedValue(undefined),
    setActionError: vi.fn(),
    setActionMessage: vi.fn(),
    setBusyRequestId: vi.fn(),
    setRequestConflict: vi.fn(),
    setSelectedRequest: vi.fn(),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("calendar request approval conflicts", () => {
  it("uses only the decision endpoint's authoritative occurrence-promotion challenge", async () => {
    const availability = vi.spyOn(apiClient, "calendarAvailability");
    const decision = vi
      .spyOn(apiClient, "calendarRequestDecision")
      .mockRejectedValueOnce(
        new ApiClientError(409, "Review the detached event conflict", {
          error: {
            code: "conflict_ack_required",
            message: "Review the detached event conflict",
            conflict_token: "authoritative-detached-token",
            conflicts: [
              {
                subject_kind: "resource",
                start: "2027-01-08T14:00",
                end: "2027-01-08T15:00",
                timezone: "Europe/Berlin",
                severity: "blocking",
                reason: "resource_reserved",
                label: "Family car is reserved",
              },
            ],
            alternatives: [],
          },
        }),
      )
      .mockResolvedValue({} as never);
    const c = context();
    const { result } = renderHook(() => useCalendarRequestActions(c));

    await act(async () => {
      await result.current.decideRequest(request, "approve");
    });

    expect(availability).not.toHaveBeenCalled();
    expect(decision.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: undefined,
      }),
    );
    expect(c.setRequestConflict).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requestId: request.id,
        requestVersion: request.version,
        token: "authoritative-detached-token",
      }),
    );

    await act(async () => {
      await result.current.decideRequest(
        request,
        "approve",
        undefined,
        undefined,
        "authoritative-detached-token",
      );
    });

    expect(decision.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: "authoritative-detached-token",
      }),
    );
  });
});
