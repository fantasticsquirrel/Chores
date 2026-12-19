import type {
  CalendarMember,
  CalendarRequest,
} from "@family-manager/family-api";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { CalendarRail } from "./CalendarRail";

const members: CalendarMember[] = [
  {
    id: "child-sam",
    kind: "child",
    display_name: "Sam",
    accent: "#456789",
    active_from: "2026-01-01",
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "parent-alex",
    kind: "parent",
    display_name: "Alex",
    accent: "#123456",
    active_from: "2026-01-01",
    active_until: null,
    is_self: false,
    can_view: false,
    can_schedule: false,
  },
  {
    id: "child-jo",
    kind: "child",
    display_name: "Jo",
    accent: "#654321",
    active_from: "2026-01-01",
    active_until: null,
    is_self: false,
    can_view: false,
    can_schedule: false,
  },
];

function request(
  index: number,
  state: CalendarRequest["state"] = "pending",
): CalendarRequest {
  return {
    id: `request-${index}`,
    version: 1,
    kind: "new_event",
    state,
    requester_member: {
      id: "child-sam",
      display_name: "Sam",
      accent: "#456789",
    },
    proposal: {
      title: `Plan ${index}`,
      time: {
        all_day: false,
        start: "2099-12-20T09:00",
        end: "2099-12-20T10:00",
        timezone: "Europe/Berlin",
      },
      requested_scope: "selected",
      suggested_member_ids: ["child-sam"],
      duration_minutes: 60,
      needs_ride: false,
      private_fields_present: false,
    },
    created_at: "2026-12-19T10:00:00Z",
    updated_at: "2026-12-19T10:00:00Z",
    expires_at: "2099-12-20T08:00:00Z",
    allowed_actions:
      state === "changes_requested"
        ? ["view", "revise", "withdraw"]
        : ["view", "withdraw"],
  };
}

function mutation(result = request(99)) {
  return {
    result,
    operation_id: "server-operation",
    replayed: false,
    affected_dates: ["2099-12-20"],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function renderRail(
  overrides: Partial<React.ComponentProps<typeof CalendarRail>> = {},
  strictMode = false,
) {
  const props: React.ComponentProps<typeof CalendarRail> = {
    requests: [],
    views: [],
    sources: [],
    members,
    timezone: "Europe/Berlin",
    proposalDate: "2099-12-20",
    proposalSessionKey: "household-1:child-user-1",
    canManage: false,
    canWrite: true,
    canProposeEvent: true,
    busyRequestId: null,
    onApplyView: vi.fn(),
    onDeleteView: vi.fn(),
    onReviewRequest: vi.fn(),
    onRequestDecision: vi.fn(),
    onWithdrawRequest: vi.fn(),
    onProposalCreated: vi.fn(),
    onProposalAccessLoss: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenDisplay: vi.fn(),
    ...overrides,
  };
  return {
    ...render(
      strictMode ? (
        <StrictMode>
          <CalendarRail {...props} />
        </StrictMode>
      ) : (
        <CalendarRail {...props} />
      ),
    ),
    props,
  };
}

function openProposal(): void {
  fireEvent.click(screen.getByRole("button", { name: "Propose an event" }));
  expect(
    screen.getByRole("dialog", { name: "Propose an event" }),
  ).toBeInTheDocument();
}

function fillRequiredProposal(): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
    target: { value: "Skating practice" },
  });
  fireEvent.change(screen.getByLabelText("Day"), {
    target: { value: "2099-12-20" },
  });
  fireEvent.change(screen.getByLabelText("Starts"), {
    target: { value: "09:00" },
  });
  fireEvent.change(screen.getByLabelText("Duration (minutes)"), {
    target: { value: "90" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("standalone child event proposals", () => {
  it("submits once while mounted after real StrictMode effect replay", async () => {
    const createRequest = vi
      .spyOn(apiClient, "calendarRequestCreate")
      .mockResolvedValue(mutation());
    const refreshed = vi.fn().mockResolvedValue(undefined);
    renderRail({ onProposalCreated: refreshed }, true);

    openProposal();
    fillRequiredProposal();
    fireEvent.click(screen.getByRole("button", { name: "Send proposal" }));

    await waitFor(() => expect(createRequest).toHaveBeenCalledOnce());
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
    expect(
      screen.queryByRole("dialog", { name: "Propose an event" }),
    ).not.toBeInTheDocument();
    expect(createRequest).toHaveBeenCalledOnce();
    expect(refreshed).toHaveBeenCalledOnce();
  });

  it("is grant-gated and keeps returned requests after the first four reachable", () => {
    const review = vi.fn();
    renderRail({
      canProposeEvent: false,
      requests: [
        request(1),
        request(2),
        request(3),
        request(4),
        request(5, "changes_requested"),
      ],
      onReviewRequest: review,
    });

    expect(
      screen.queryByRole("button", { name: "Propose an event" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Plan 5" }));
    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({ id: "request-5", state: "changes_requested" }),
    );
  });

  it("submits a source-free new-event proposal with the locked requester and selected roster only", async () => {
    const createRequest = vi
      .spyOn(apiClient, "calendarRequestCreate")
      .mockResolvedValue(mutation());
    const createEvent = vi.spyOn(apiClient, "calendarCreate");
    const refreshed = vi.fn().mockResolvedValue(undefined);
    renderRail({ onProposalCreated: refreshed });

    openProposal();
    expect(
      screen.getByText(/Household time zone: Europe\/Berlin/),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "Selected people" }));
    expect(screen.getByRole("checkbox", { name: "Sam (you)" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sam (you)" })).toBeDisabled();
    fillRequiredProposal();
    fireEvent.click(screen.getByRole("checkbox", { name: "Alex" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Ride needed" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "Private note for parents" }),
      { target: { value: "Please ask about pickup." } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Send proposal" }));

    await waitFor(() => expect(createRequest).toHaveBeenCalledOnce());
    const payload = createRequest.mock.calls[0][0];
    expect(payload).toEqual({
      operation_id: expect.any(String),
      kind: "new_event",
      proposal: {
        title: "Skating practice",
        time: {
          all_day: false,
          start: "2099-12-20T09:00",
          end: "2099-12-20T10:30",
          timezone: "Europe/Berlin",
          start_offset_choice: "earlier",
          end_offset_choice: "earlier",
        },
        requested_scope: "selected",
        suggested_member_ids: ["child-sam", "parent-alex"],
        duration_minutes: 90,
        needs_ride: true,
        private_fields_present: false,
        recurrence: null,
      },
      requester_note: "Please ask about pickup.",
    });
    expect(payload).not.toHaveProperty("source_event_id");
    expect(payload).not.toHaveProperty("source_event_version");
    expect(createEvent).not.toHaveBeenCalled();
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
  });

  it("keeps the draft and operation id across a transient retry and blocks rapid duplicates", async () => {
    const pending = deferred<ReturnType<typeof mutation>>();
    const createRequest = vi
      .spyOn(apiClient, "calendarRequestCreate")
      .mockRejectedValueOnce(
        new ApiClientError(503, "Calendar is temporarily unavailable.", {
          error: { code: "service_unavailable" },
        }),
      )
      .mockReturnValueOnce(pending.promise);
    const refreshed = vi.fn().mockResolvedValue(undefined);
    renderRail({ onProposalCreated: refreshed });
    openProposal();
    fillRequiredProposal();

    const submit = screen.getByRole("button", { name: "Send proposal" });
    fireEvent.click(submit);
    expect(
      await screen.findByRole("alert", {
        name: "Proposal could not be sent",
      }),
    ).toHaveTextContent("Calendar is temporarily unavailable.");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue(
      "Skating practice",
    );

    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(createRequest).toHaveBeenCalledTimes(2);
    expect(createRequest.mock.calls[0][0].operation_id).toBe(
      createRequest.mock.calls[1][0].operation_id,
    );
    expect(submit).toBeDisabled();

    pending.resolve(mutation());
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
  });

  it("keeps a pending proposal mounted and immutable through every dismissal path", async () => {
    const pending = deferred<ReturnType<typeof mutation>>();
    vi.spyOn(apiClient, "calendarRequestCreate").mockReturnValueOnce(
      pending.promise,
    );
    const refreshed = vi.fn().mockResolvedValue(undefined);
    renderRail({ onProposalCreated: refreshed });
    openProposal();
    fillRequiredProposal();

    fireEvent.click(screen.getByRole("button", { name: "Send proposal" }));

    const dialog = screen.getByRole("dialog", { name: "Propose an event" });
    const close = screen.getByRole("button", {
      name: "Close Propose an event",
    });
    expect(close).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Title" })).toBeDisabled();

    fireEvent.click(close);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(dialog.parentElement as HTMLElement);
    expect(
      screen.getByRole("dialog", { name: "Propose an event" }),
    ).toBeInTheDocument();

    pending.resolve(mutation());
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
    expect(
      screen.queryByRole("dialog", { name: "Propose an event" }),
    ).not.toBeInTheDocument();
  });

  it("allows dismissal again after a proposal failure", async () => {
    vi.spyOn(apiClient, "calendarRequestCreate").mockRejectedValueOnce(
      new ApiClientError(503, "Calendar is temporarily unavailable.", {
        error: { code: "service_unavailable" },
      }),
    );
    renderRail();
    openProposal();
    fillRequiredProposal();
    fireEvent.click(screen.getByRole("button", { name: "Send proposal" }));

    await screen.findByRole("alert", {
      name: "Proposal could not be sent",
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Close Propose an event" }),
    );

    expect(
      screen.queryByRole("dialog", { name: "Propose an event" }),
    ).not.toBeInTheDocument();
  });

  it("reports access loss and ignores a completion after logout unmounts the draft", async () => {
    const accessLoss = vi.fn();
    vi.spyOn(apiClient, "calendarRequestCreate").mockRejectedValueOnce(
      new ApiClientError(403, "Calendar access changed.", {
        error: { code: "forbidden" },
      }),
    );
    const first = renderRail({ onProposalAccessLoss: accessLoss });
    openProposal();
    fillRequiredProposal();
    fireEvent.click(screen.getByRole("button", { name: "Send proposal" }));
    await waitFor(() => expect(accessLoss).toHaveBeenCalledOnce());
    first.unmount();

    const pending = deferred<ReturnType<typeof mutation>>();
    vi.spyOn(apiClient, "calendarRequestCreate").mockReturnValueOnce(
      pending.promise,
    );
    const refreshed = vi.fn();
    const second = renderRail({ onProposalCreated: refreshed });
    openProposal();
    fillRequiredProposal();
    fireEvent.click(screen.getByRole("button", { name: "Send proposal" }));
    second.rerender(
      <CalendarRail
        {...second.props}
        proposalSessionKey="none:none"
        canProposeEvent={false}
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: "Propose an event" }),
    ).not.toBeInTheDocument();
    pending.resolve(mutation());

    await Promise.resolve();
    await Promise.resolve();
    expect(refreshed).not.toHaveBeenCalled();
  });
});
