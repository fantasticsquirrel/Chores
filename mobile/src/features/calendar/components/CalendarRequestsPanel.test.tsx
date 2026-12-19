import type { CalendarRequest } from "@family-manager/family-api/models/calendar";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { ApiClientError, apiClient } from "../../../api/client";
import { ModuleAccessProvider } from "../../../modules/ModuleAccessContext";
import { CalendarRequestsPanel } from "./CalendarRequestsPanel";

const grant = {
  key: "calendar" as const,
  name: "Calendar",
  description: "",
  can_manage: true,
};
const members = [
  {
    id: "child:sam",
    kind: "child" as const,
    display_name: "Sam",
    accent: "#456",
    active_from: null,
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "parent:jo",
    kind: "parent" as const,
    display_name: "Jo",
    accent: "#654",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];
const request: CalendarRequest = {
  id: "request-1",
  version: 3,
  kind: "promote_event",
  state: "pending",
  requester_member: { id: "child:sam", display_name: "Sam", accent: "#456" },
  source_event_id: "event-private",
  source_event_version: 7,
  original_occurrence_key: "2026-12-20T15:00",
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
    suggested_member_ids: ["parent:jo"],
    needs_ride: true,
    private_fields_present: true,
  },
  requester_note: "Can Jo drive?",
  created_at: "2026-12-18T10:00:00Z",
  updated_at: "2026-12-18T10:00:00Z",
  expires_at: "2026-12-20T15:00:00Z",
  allowed_actions: ["view", "decide", "withdraw", "revise"],
};

function mount(
  options: {
    canReview?: boolean;
    canWrite?: boolean;
    requests?: CalendarRequest[];
  } = {},
) {
  const onReload = jest.fn(async () => undefined);
  const onAccessRevoked = jest.fn();
  render(
    <ModuleAccessProvider
      module={
        options.canWrite === false ? { ...grant, can_manage: false } : grant
      }
    >
      <CalendarRequestsPanel
        canReview={options.canReview ?? false}
        canWrite={options.canWrite ?? true}
        defaultMemberId="child:sam"
        error={null}
        members={members}
        onAccessRevoked={onAccessRevoked}
        onClose={jest.fn()}
        onReload={onReload}
        requests={options.requests ?? [request]}
        timezone="Europe/Berlin"
      />
    </ModuleAccessProvider>,
  );
  return { onAccessRevoked, onReload };
}

describe("CalendarRequestsPanel", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("requires a deliberate review and sends the exact conflict token", async () => {
    const availability = jest.spyOn(apiClient, "calendarAvailability");
    const decide = jest
      .spyOn(apiClient, "calendarRequestDecision")
      .mockRejectedValueOnce(
        new ApiClientError(409, "Review conflict", {
          error: {
            code: "conflict_ack_required",
            message: "Review conflict",
            conflict_token: "signed-authoritative-token",
            conflicts: [
              {
                subject_kind: "resource",
                subject_id: "car",
                start: "2026-12-20T15:00",
                end: "2026-12-20T16:00",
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
      .mockRejectedValueOnce(
        new ApiClientError(409, "Conflict changed", {
          error: {
            code: "conflict_changed",
            message: "Conflict changed",
            conflict_token: "signed-replacement-token",
            conflicts: [
              {
                subject_kind: "resource",
                subject_id: "car",
                start: "2026-12-20T15:00",
                end: "2026-12-20T16:00",
                timezone: "Europe/Berlin",
                severity: "blocking",
                reason: "resource_reserved",
                label: "Family car timing changed",
              },
            ],
            alternatives: [],
          },
        }),
      )
      .mockResolvedValue({} as never);
    mount({ canReview: true });

    fireEvent.press(screen.getByRole("button", { name: "Approve Skating" }));
    expect(await screen.findByText(/Family car is reserved/)).toBeTruthy();
    expect(availability).not.toHaveBeenCalled();
    expect(decide).toHaveBeenCalledWith(
      "request-1",
      expect.objectContaining({
        conflict_acknowledgement_token: undefined,
      }),
    );
    fireEvent.press(
      screen.getByRole("button", { name: "Acknowledge conflict and approve" }),
    );
    await waitFor(() =>
      expect(decide).toHaveBeenLastCalledWith(
        "request-1",
        expect.objectContaining({
          expected_version: 3,
          source_event_expected_version: 7,
          conflict_acknowledgement_token: "signed-authoritative-token",
        }),
      ),
    );
    expect(await screen.findByText(/Family car timing changed/)).toBeTruthy();
    fireEvent.press(
      screen.getByRole("button", {
        name: "Acknowledge conflict and approve",
      }),
    );
    await waitFor(() =>
      expect(decide).toHaveBeenLastCalledWith(
        "request-1",
        expect.objectContaining({
          conflict_acknowledgement_token: "signed-replacement-token",
        }),
      ),
    );
  });

  it("shows recurrence approval scope and the private-data boundary", () => {
    mount({
      canReview: true,
      requests: [
        request,
        { ...request, id: "request-following", recurrence_scope: "following" },
        { ...request, id: "request-series", recurrence_scope: "series" },
      ],
    });

    expect(screen.getByText("Approval covers: This date only")).toBeTruthy();
    expect(
      screen.getByText("Approval covers: This and following dates"),
    ).toBeTruthy();
    expect(screen.getByText("Approval covers: Entire series")).toBeTruthy();
    expect(screen.getAllByText(/Private details stay private/)).toHaveLength(3);
  });

  it("publishes edited fields with authorized names and the requester included once", async () => {
    jest.spyOn(apiClient, "calendarAvailability").mockResolvedValue({
      conflicts: [],
      alternatives: [],
      checked_horizon: {
        start: "2026-12-20",
        end: "2026-12-21",
        complete: true,
        occurrence_count: 1,
      },
    });
    const decide = jest
      .spyOn(apiClient, "calendarRequestDecision")
      .mockResolvedValue({} as never);
    mount({ canReview: true });
    expect(screen.getByText(/Sam, Jo/)).toBeTruthy();
    fireEvent.changeText(
      screen.getByLabelText("Reviewed title for Skating"),
      "Skating with Jo",
    );
    fireEvent.press(screen.getByRole("button", { name: "Edit & approve" }));

    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(
        "request-1",
        expect.objectContaining({
          decision: "edit_and_approve",
          published_event: expect.objectContaining({
            title: "Skating with Jo",
            participants: [
              { member_id: "child:sam", role: "required" },
              { member_id: "parent:jo", role: "required" },
            ],
          }),
        }),
      ),
    );
  });

  it("offers no request writes to a view-only account even with stale allowed actions", () => {
    mount({ canReview: false, canWrite: false });
    expect(
      screen.getByText("View-only requests. Management controls are hidden."),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Request title")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Approve Skating" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Withdraw Skating" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Revise Skating" })).toBeNull();
  });

  it("reuses the create operation id after an ambiguous failure", async () => {
    const create = jest
      .spyOn(apiClient, "calendarRequestCreate")
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce({} as never);
    mount({ requests: [] });
    fireEvent.changeText(screen.getByLabelText("Request title"), "Library");
    fireEvent.changeText(screen.getByLabelText("Request date"), "2026-12-22");
    fireEvent.press(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText(/connection lost/)).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]?.[0].operation_id).toBe(
      create.mock.calls[0]?.[0].operation_id,
    );
  });
});
