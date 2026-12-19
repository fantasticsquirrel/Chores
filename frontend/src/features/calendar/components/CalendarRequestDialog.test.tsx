import type { CalendarRequest } from "@family-manager/family-api";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CalendarRequestDialog } from "./CalendarRequestDialog";

const request: CalendarRequest = {
  id: "request-1",
  version: 3,
  kind: "promote_event",
  state: "pending",
  requester_member: { id: "child-sam", display_name: "Sam", accent: "#456" },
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
    private_fields_present: true,
  },
  created_at: "2027-01-01T10:00:00Z",
  updated_at: "2027-01-01T10:00:00Z",
  expires_at: "2027-01-08T13:00:00Z",
  allowed_actions: ["view", "decide"],
};

const members = [
  {
    id: "parent-alex",
    kind: "parent" as const,
    display_name: "Alex",
    accent: "#654321",
    active_from: null,
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  },
];

describe("calendar request review visibility", () => {
  it.each([
    ["occurrence", "This date only"],
    ["following", "This and following dates"],
    ["series", "Entire series"],
  ] as const)(
    "shows the %s approval scope and private-data boundary",
    (scope, label) => {
      render(
        <CalendarRequestDialog
          busy={false}
          canManage
          canWrite
          conflictReview={null}
          members={members}
          onClearConflictReview={vi.fn()}
          onClose={vi.fn()}
          onDecision={vi.fn()}
          onRevise={vi.fn()}
          onWithdraw={vi.fn()}
          request={{ ...request, recurrence_scope: scope }}
        />,
      );

      expect(screen.getByText("Approval covers")).toBeVisible();
      expect(screen.getByText(label)).toBeVisible();
      expect(
        screen.getByText(/Private details.*stay private.*not included/i),
      ).toBeVisible();
      expect(
        screen.queryByText(/explicitly selected/i),
      ).not.toBeInTheDocument();
    },
  );

  it("retries explicitly with only a challenge for the current request version", () => {
    const onDecision = vi.fn();
    const props = {
      busy: false,
      canManage: true,
      canWrite: true,
      members,
      onClearConflictReview: vi.fn(),
      onClose: vi.fn(),
      onDecision,
      onRevise: vi.fn(),
      onWithdraw: vi.fn(),
      request,
    };
    const { rerender } = render(
      <CalendarRequestDialog
        {...props}
        conflictReview={{
          requestId: request.id,
          requestVersion: request.version,
          decision: "approve",
          token: "authoritative-token",
          conflicts: [],
          alternatives: [],
        }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Acknowledge conflict and approve",
      }),
    );
    expect(onDecision).toHaveBeenCalledWith(
      "approve",
      undefined,
      undefined,
      "authoritative-token",
    );

    rerender(
      <CalendarRequestDialog
        {...props}
        conflictReview={{
          requestId: request.id,
          requestVersion: request.version - 1,
          decision: "approve",
          token: "old-token",
          conflicts: [],
          alternatives: [],
        }}
      />,
    );
    expect(
      screen.queryByRole("button", {
        name: "Acknowledge conflict and approve",
      }),
    ).not.toBeInTheDocument();
  });
});
