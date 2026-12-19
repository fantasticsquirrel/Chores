import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { Alert, Modal } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ApiClientError, apiClient } from "../../../api/client";
import type {
  CalendarAvailabilityResponse,
  CalendarEvent,
  CalendarMember,
} from "@family-manager/family-api/models";
import { CalendarEventEditor } from "./CalendarEventEditor";
import { defaultRecurrence, draftFromSeed } from "./editorState";
import {
  applyTemplateToDraft,
  templateWriteFromDraft,
} from "./personalTemplates";

const members: CalendarMember[] = [
  {
    id: "parent-alex",
    kind: "parent",
    display_name: "Alex",
    accent: "#286a5b",
    active_from: null,
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "child-sam",
    kind: "child",
    display_name: "Sam",
    accent: "#d98564",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "child-jo",
    kind: "child",
    display_name: "Jo",
    accent: "#7e9cad",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

const event: CalendarEvent = {
  id: "event-1",
  version: 4,
  created_by_member_id: "parent-alex",
  organizer_member_id: "parent-alex",
  scope: "selected",
  title: "Library club",
  description: "Return books",
  private_notes: "Ask about the hold",
  place: "Central Library",
  tags: ["school"],
  status: "confirmed",
  busy_mode: "busy",
  time: {
    all_day: false,
    start: "2026-12-19T15:30",
    end: "2026-12-19T17:00",
    timezone: "Europe/Berlin",
  },
  recurrence: null,
  viewers: [{ member_id: "child-sam" }],
  participants: [
    { member_id: "child-sam", role: "required", response: "needs_action" },
  ],
  guests: [],
  transport_legs: [],
  resource_reservations: [],
  reminder_rules: [],
  screen_publication: { mode: "hidden" },
  source_links: [],
  deleted_at: null,
  recoverable_until: null,
  allowed_actions: ["view", "update", "cancel", "duplicate", "rsvp"],
};

const clearAvailability = {
  conflicts: [],
  alternatives: [],
  checked_horizon: {
    start: "2026-12-19",
    end: "2026-12-20",
    complete: true,
    occurrence_count: 1,
  },
  conflict_acknowledgement_token: "clear-token",
};

function renderEditor(
  props: Partial<React.ComponentProps<typeof CalendarEventEditor>> = {},
) {
  return render(editorTree(props));
}

function editorTree(
  props: Partial<React.ComponentProps<typeof CalendarEventEditor>> = {},
) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 24, bottom: 20, left: 0, right: 0 },
      }}
    >
      <CalendarEventEditor
        mode={{
          kind: "create",
          seed: {
            date: "2026-12-19",
            startLocal: "2026-12-19T15:30",
            endLocal: "2026-12-19T16:30",
            memberIds: ["child-sam"],
          },
        }}
        members={members}
        timezone="Europe/Berlin"
        canManage
        onClose={jest.fn()}
        onSaved={jest.fn()}
        {...props}
      />
    </SafeAreaProvider>
  );
}

afterEach(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  jest
    .spyOn(apiClient, "calendarAvailability")
    .mockResolvedValue(clearAvailability);
  jest
    .spyOn(apiClient, "calendarSourceOptions")
    .mockImplementation(async ({ kind }) => ({ kind, options: [] }));
  jest.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
    user: {
      id: 1,
      household_id: 7,
      email: "alex@example.test",
      role: "PARENT",
      child_id: null,
      is_household_owner: true,
    },
    csrf_token: "test",
  });
  jest.spyOn(apiClient, "listHomeschoolSubjects").mockResolvedValue([]);
  jest.spyOn(apiClient, "listDiscoveryChildren").mockResolvedValue([]);
  jest.spyOn(apiClient, "listDiscoveryExplorations").mockResolvedValue([]);
  jest.spyOn(apiClient, "listRecipes").mockResolvedValue([]);
  jest.spyOn(apiClient, "listChores").mockResolvedValue([]);
  jest.spyOn(apiClient, "calendarLayers").mockResolvedValue({
    items: [],
    source_summaries: [{ layer: "chores", status: "complete", count: 0 }],
    next_cursor: null,
  });
  jest.spyOn(apiClient, "calendarTemplates").mockResolvedValue({ items: [] });
  jest.spyOn(apiClient, "getMyModules").mockResolvedValue({
    modules: [
      { key: "calendar", name: "Calendar", description: "", can_manage: true },
      {
        key: "homeschool",
        name: "Homeschool",
        description: "",
        can_manage: true,
      },
      { key: "chores", name: "Chores", description: "", can_manage: true },
      { key: "recipes", name: "Recipes", description: "", can_manage: true },
      {
        key: "discovery-lab",
        name: "Discovery Lab",
        description: "",
        can_manage: true,
      },
    ],
  });
});

describe("CalendarEventEditor", () => {
  it("clears event A before a denied event B load and retries and saves only B", async () => {
    const eventB: CalendarEvent = {
      ...event,
      id: "event-2",
      version: 8,
      title: "Dentist appointment",
      description: "Bring insurance card",
      private_notes: "Use the side entrance",
    };
    const load = jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValueOnce({ event })
      .mockRejectedValueOnce(
        new ApiClientError(403, "This event is unavailable.", {
          error: { code: "forbidden", message: "This event is unavailable." },
        }),
      )
      .mockResolvedValueOnce({ event: eventB });
    const update = jest.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: { event: { ...eventB, title: "Dentist and pharmacy" } },
      operation_id: "update-event-2",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    const view = renderEditor({
      mode: { kind: "edit", eventId: event.id },
    });
    await screen.findByDisplayValue("Library club");
    fireEvent.press(screen.getByText("More details"));
    expect(screen.getByDisplayValue("Ask about the hold")).toBeTruthy();
    expect(screen.getByText("Duplicate event")).toBeTruthy();

    view.rerender(editorTree({ mode: { kind: "edit", eventId: eventB.id } }));
    expect(await screen.findByText("Could not open this event")).toBeTruthy();
    expect(screen.queryByDisplayValue("Library club")).toBeNull();
    expect(screen.queryByDisplayValue("Ask about the hold")).toBeNull();
    expect(screen.queryByText("Duplicate event")).toBeNull();
    expect(screen.queryByText("Save changes")).toBeNull();

    fireEvent.press(screen.getByText("Try again"));
    await screen.findByDisplayValue("Dentist appointment");
    expect(load).toHaveBeenNthCalledWith(2, eventB.id, undefined);
    expect(load).toHaveBeenNthCalledWith(3, eventB.id, undefined);
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Dentist and pharmacy",
    );
    fireEvent.press(screen.getByText("Save changes"));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(
      eventB.id,
      expect.objectContaining({
        expected_version: eventB.version,
        changes: expect.objectContaining({ title: "Dentist and pharmacy" }),
      }),
    );
  });

  it("isolates recurring occurrence identities and ignores an older load response", async () => {
    const recurring: CalendarEvent = {
      ...event,
      recurrence: defaultRecurrence("2026-12-19"),
    };
    const occurrenceB = {
      ...recurring,
      title: "Second occurrence",
      time: {
        ...recurring.time,
        start: "2026-12-26T15:30",
        end: "2026-12-26T17:00",
      },
    };
    const occurrenceC = {
      ...recurring,
      title: "Third occurrence",
      time: {
        ...recurring.time,
        start: "2027-01-02T15:30",
        end: "2027-01-02T17:00",
      },
    };
    const lateB = deferred<{ event: CalendarEvent }>();
    const load = jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValueOnce({ event: recurring })
      .mockReturnValueOnce(lateB.promise)
      .mockResolvedValueOnce({ event: occurrenceC });
    const view = renderEditor({
      mode: {
        kind: "edit",
        eventId: recurring.id,
        originalOccurrenceKey: "2026-12-19T15:30",
      },
    });
    await screen.findByDisplayValue("Library club");

    view.rerender(
      editorTree({
        mode: {
          kind: "edit",
          eventId: recurring.id,
          originalOccurrenceKey: "2026-12-26T15:30",
        },
      }),
    );
    view.rerender(
      editorTree({
        mode: {
          kind: "edit",
          eventId: recurring.id,
          originalOccurrenceKey: "2027-01-02T15:30",
        },
      }),
    );
    await screen.findByDisplayValue("Third occurrence");
    await act(async () => {
      lateB.resolve({ event: occurrenceB });
      await lateB.promise;
    });
    expect(screen.getByDisplayValue("Third occurrence")).toBeTruthy();
    expect(screen.queryByDisplayValue("Second occurrence")).toBeNull();
    expect(load).toHaveBeenNthCalledWith(2, recurring.id, "2026-12-26T15:30");
    expect(load).toHaveBeenNthCalledWith(3, recurring.id, "2027-01-02T15:30");
  });

  it("does not carry event authority across the current account identity", async () => {
    const replacementMembers: CalendarMember[] = members.map((member) =>
      member.id === "parent-alex"
        ? { ...member, id: "parent-riley", display_name: "Riley" }
        : member,
    );
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValueOnce({ event })
      .mockRejectedValueOnce(
        new ApiClientError(404, "This event is unavailable.", {
          error: { code: "not_found", message: "This event is unavailable." },
        }),
      );
    const mode = { kind: "edit" as const, eventId: event.id };
    const view = renderEditor({ mode });
    await screen.findByDisplayValue("Library club");
    fireEvent.press(screen.getByText("More details"));
    expect(screen.getByDisplayValue("Ask about the hold")).toBeTruthy();

    view.rerender(editorTree({ members: replacementMembers, mode }));
    expect(await screen.findByText("Could not open this event")).toBeTruthy();
    expect(screen.queryByDisplayValue("Library club")).toBeNull();
    expect(screen.queryByDisplayValue("Ask about the hold")).toBeNull();
    expect(screen.queryByText("Save changes")).toBeNull();
  });

  it("keeps a same-identity edit draft through a temporary write lock", async () => {
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({ event });
    const update = jest.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: { event: { ...event, title: "Unsaved shell draft" } },
      operation_id: "same-editor-update",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    const mode = { kind: "edit" as const, eventId: event.id };
    const view = renderEditor({ mode });
    await screen.findByDisplayValue("Library club");
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Unsaved shell draft",
    );

    view.rerender(editorTree({ mode, writeLocked: true }));
    expect(screen.getByDisplayValue("Unsaved shell draft").props.editable).toBe(
      false,
    );
    expect(update).not.toHaveBeenCalled();
    view.rerender(editorTree({ mode, writeLocked: false }));
    expect(screen.getByDisplayValue("Unsaved shell draft").props.editable).toBe(
      true,
    );
    fireEvent.press(screen.getByText("Save changes"));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(
      event.id,
      expect.objectContaining({
        expected_version: event.version,
        changes: expect.objectContaining({ title: "Unsaved shell draft" }),
      }),
    );
  });

  it("shows child-owner personal visibility to a supervising parent", async () => {
    const childPersonalEvent: CalendarEvent = {
      ...event,
      id: "child-personal-event",
      scope: "personal",
      created_by_member_id: "child-sam",
      organizer_member_id: "child-sam",
      viewers: [],
      participants: [
        {
          member_id: "parent-alex",
          role: "required",
          response: "needs_action",
        },
      ],
      private_notes: undefined,
      reminder_rules: undefined,
    };
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValue({ event: childPersonalEvent });

    renderEditor({
      mode: { kind: "edit", eventId: childPersonalEvent.id },
    });

    expect(
      await screen.findByText(
        "The child and their parents can see it. Private notes stay private.",
      ),
    ).toBeTruthy();
  });

  it("keeps all-day templates date-relative and omits a timed duration", () => {
    const draft = draftFromSeed(
      {
        date: "2026-12-19",
        startLocal: "2026-12-19T15:30",
        endLocal: "2026-12-19T16:30",
        memberIds: ["child-sam"],
      },
      "Europe/Berlin",
      members,
    );
    const applied = applyTemplateToDraft(draft, {
      id: "template-day",
      version: 1,
      name: "Day plan",
      title: "Family day",
      color: null,
      tags: ["family"],
      all_day: true,
      duration_minutes: null,
      reminder_rules: null,
    });

    expect(applied).toEqual(
      expect.objectContaining({
        allDay: true,
        start: "2026-12-19",
        end: "2026-12-20",
        timezone: "Europe/Berlin",
        reminderRules: draft.reminderRules,
      }),
    );
    expect(templateWriteFromDraft(applied, "Day plan", false)).toEqual({
      name: "Day plan",
      title: "Family day",
      color: null,
      tags: ["family"],
      all_day: true,
      reminder_rules: null,
    });
  });

  it("creates a selected event with viewers kept separate from required participants", async () => {
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event, occurrence: undefined },
      operation_id: "create-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    const onSaved = jest.fn();
    renderEditor({ onSaved });

    fireEvent.changeText(screen.getByLabelText("Event title"), "Library club");
    fireEvent.press(screen.getByRole("button", { name: "Jo can view" }));
    fireEvent.press(screen.getByText("Save event"));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        operation_id: expect.any(String),
        event: expect.objectContaining({
          title: "Library club",
          scope: "selected",
          viewer_member_ids: ["child-sam", "child-jo"],
          participants: [{ member_id: "child-sam", role: "required" }],
          time: {
            all_day: false,
            start: "2026-12-19T15:30",
            end: "2026-12-19T16:30",
            timezone: "Europe/Berlin",
          },
        }),
      }),
    );
    expect(onSaved).toHaveBeenCalledWith({
      eventId: "event-1",
      originalOccurrenceKey: undefined,
      affectedDates: ["2026-12-19"],
    });
  });

  it("defaults an unfiltered empty member seed to the schedulable parent and checks their conflict", async () => {
    const selfConflict: CalendarAvailabilityResponse = {
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "parent-alex",
          start: "2026-12-19T15:30",
          end: "2026-12-19T16:30",
          timezone: "Europe/Berlin",
          severity: "blocking",
          reason: "busy",
          label: "Busy",
        },
      ],
      alternatives: [],
      checked_horizon: {
        start: "2026-12-19",
        end: "2026-12-20",
        complete: true,
        occurrence_count: 1,
      },
      conflict_acknowledgement_token: "self-conflict-token",
    };
    const availability = jest
      .mocked(apiClient.calendarAvailability)
      .mockResolvedValue(selfConflict);
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event, occurrence: undefined },
      operation_id: "self-create",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    renderEditor({
      mode: {
        kind: "create",
        seed: {
          date: "2026-12-19",
          startLocal: "2026-12-19T15:30",
          endLocal: "2026-12-19T16:30",
          memberIds: [],
        },
      },
    });

    fireEvent.changeText(screen.getByLabelText("Event title"), "Planning time");
    fireEvent.press(screen.getByText("Save event"));

    expect(await screen.findByText(/Busy · Alex/)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    expect(availability).toHaveBeenCalledWith(
      expect.objectContaining({
        required_member_ids: ["parent-alex"],
        optional_member_ids: [],
        proposed_candidate: expect.objectContaining({
          time: {
            all_day: false,
            start: "2026-12-19T15:30",
            end: "2026-12-19T16:30",
            timezone: "Europe/Berlin",
          },
        }),
      }),
    );

    fireEvent.press(screen.getByText("Acknowledge this overlap"));
    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        conflict_acknowledgement_token: "self-conflict-token",
        event: expect.objectContaining({
          viewer_member_ids: ["parent-alex"],
          participants: [{ member_id: "parent-alex", role: "required" }],
        }),
      }),
    );
  });

  it("keeps an explicit child selection scoped to that child without adding the parent", async () => {
    const availability = jest.mocked(apiClient.calendarAvailability);
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event, occurrence: undefined },
      operation_id: "child-create",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    renderEditor();

    fireEvent.changeText(screen.getByLabelText("Event title"), "Reading hour");
    fireEvent.press(screen.getByText("Save event"));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(availability).toHaveBeenCalledWith(
      expect.objectContaining({
        required_member_ids: ["child-sam"],
        optional_member_ids: [],
      }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          viewer_member_ids: ["child-sam"],
          participants: [{ member_id: "child-sam", role: "required" }],
        }),
      }),
    );
    expect(availability.mock.calls[0]?.[0].required_member_ids).not.toContain(
      "parent-alex",
    );
  });

  it("reviews a later optional-member conflict before saving a weekly event", async () => {
    const laterConflict: CalendarAvailabilityResponse = {
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child-jo",
          start: "2026-12-26T15:30",
          end: "2026-12-26T16:30",
          timezone: "Europe/Berlin",
          severity: "warning",
          reason: "busy",
          label: "Busy",
        },
      ],
      alternatives: [],
      checked_horizon: {
        start: "2026-12-19",
        end: "2027-03-19",
        complete: true,
        occurrence_count: 13,
      },
      conflict_acknowledgement_token: "later-optional-token",
    };
    const changedConflict: CalendarAvailabilityResponse = {
      ...laterConflict,
      conflicts: [
        {
          ...laterConflict.conflicts[0],
          start: "2027-01-02T15:30",
          end: "2027-01-02T16:30",
        },
      ],
      conflict_acknowledgement_token: "changed-optional-token",
    };
    let serverResult = laterConflict;
    const availability = jest
      .mocked(apiClient.calendarAvailability)
      .mockImplementation(async () => serverResult);
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event, occurrence: undefined },
      operation_id: "weekly-create",
      replayed: false,
      affected_dates: ["2026-12-19", "2026-12-26", "2027-01-02"],
    });
    renderEditor();

    fireEvent.changeText(screen.getByLabelText("Event title"), "Weekly walk");
    fireEvent.press(screen.getByRole("button", { name: "Jo optional" }));
    fireEvent.press(screen.getByText("Repeat and travel"));
    fireEvent.press(screen.getByText("Weekly"));
    fireEvent.press(screen.getByText("Save event"));

    expect(
      await screen.findByText(/Busy · Jo · 2026-12-26/),
    ).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    const expectedAvailability = expect.objectContaining({
      required_member_ids: ["child-sam"],
      optional_member_ids: ["child-jo"],
      recurrence: defaultRecurrence("2026-12-19"),
      proposed_candidate: expect.objectContaining({
        time: {
          all_day: false,
          start: "2026-12-19T15:30",
          end: "2026-12-19T16:30",
          timezone: "Europe/Berlin",
        },
      }),
    });
    expect(availability).toHaveBeenCalledWith(expectedAvailability);

    fireEvent.press(screen.getByText("Acknowledge this overlap"));
    serverResult = changedConflict;
    fireEvent.press(screen.getByText("Save event"));
    expect(
      await screen.findByText(/Busy · Jo · 2027-01-02/),
    ).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Acknowledge this overlap" }).props
        .accessibilityState,
    ).toEqual({ selected: false, disabled: false });

    fireEvent.press(screen.getByText("Acknowledge this overlap"));
    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(availability).toHaveBeenCalledTimes(3);
    for (const [request] of availability.mock.calls) {
      expect(request).toEqual(expectedAvailability);
    }
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        conflict_acknowledgement_token: "changed-optional-token",
        event: expect.objectContaining({
          recurrence: defaultRecurrence("2026-12-19"),
          participants: [
            { member_id: "child-sam", role: "required" },
            { member_id: "child-jo", role: "optional" },
          ],
        }),
      }),
    );
  });

  it("keeps a non-viewable member warning private while preserving review details", async () => {
    const privateWarning: CalendarAvailabilityResponse = {
      ...clearAvailability,
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child-jo",
          start: "2026-12-19T15:30",
          end: "2026-12-19T16:30",
          timezone: "Europe/Berlin",
          severity: "warning",
          reason: "busy",
          label: "Sensitive therapy appointment",
        },
      ],
      conflict_acknowledgement_token: "private-warning-token",
    };
    jest.mocked(apiClient.calendarAvailability).mockResolvedValue(privateWarning);
    renderEditor({
      members: members.map((member) =>
        member.id === "child-jo" ? { ...member, can_view: false } : member,
      ),
    });

    fireEvent.press(screen.getByRole("button", { name: "Jo optional" }));
    fireEvent.press(screen.getByText("Check availability"));

    expect(
      await screen.findByText(
        "Schedule conflict · Private schedule · 2026-12-19 · 15:30–16:30",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Jo · 2026-12-19/)).toBeNull();
    expect(screen.queryByText(/Sensitive therapy appointment/)).toBeNull();
    expect(screen.queryByText(/Optional warning/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Acknowledge this overlap" }),
    ).toBeTruthy();
  });

  it("checks availability, applies an alternative, and requires explicit overlap acknowledgement", async () => {
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const initialAvailability: CalendarAvailabilityResponse = {
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child-sam",
          start: "2026-12-19T15:30",
          end: "2026-12-19T16:30",
          timezone: "Europe/Berlin",
          severity: "blocking",
          reason: "busy",
          label: "Sam is busy",
        },
      ],
      alternatives: [
        {
          start: "2026-12-19T17:00",
          end: "2026-12-19T18:00",
          timezone: "Europe/Berlin",
          optional_clash_count: 0,
          travel_pressure: 0,
          conflicts: [],
        },
      ],
      checked_horizon: {
        start: "2026-12-19",
        end: "2026-12-20",
        complete: true,
        occurrence_count: 1,
      },
      conflict_acknowledgement_token: "ack-token",
    };
    const changedAvailability: CalendarAvailabilityResponse = {
      ...initialAvailability,
      conflicts: [
        {
          ...initialAvailability.conflicts[0],
          subject_id: "child-jo",
          label: "Jo is busy",
        },
      ],
      conflict_acknowledgement_token: "changed-token",
    };
    jest
      .mocked(apiClient.calendarAvailability)
      .mockResolvedValueOnce(initialAvailability)
      .mockResolvedValueOnce(initialAvailability)
      .mockResolvedValueOnce(initialAvailability)
      .mockResolvedValueOnce(changedAvailability)
      .mockResolvedValue(changedAvailability);
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event, occurrence: undefined },
      operation_id: "op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    renderEditor();
    await screen.findByText("Availability is rechecked when you save.");
    fireEvent.changeText(screen.getByLabelText("Event title"), "Library club");
    fireEvent.press(screen.getByText("Check availability"));
    await screen.findByText(/Sam is busy/);

    fireEvent.press(screen.getByText("Use 17:00–18:00"));
    expect(screen.getByLabelText("Starts").props.value).toBe(
      "2026-12-19T17:00",
    );
    expect(screen.queryByText("Acknowledge this overlap")).toBeNull();

    fireEvent.changeText(screen.getByLabelText("Starts"), "2026-12-19T15:30");
    fireEvent.changeText(screen.getByLabelText("Ends"), "2026-12-19T16:30");
    fireEvent.press(screen.getByText("Check availability"));
    await screen.findByText("Acknowledge this overlap");
    fireEvent.press(screen.getByText("Save event"));
    expect(create).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Review and acknowledge the blocking overlap/),
    ).toBeTruthy();
    fireEvent.press(screen.getByText("Acknowledge this overlap"));
    fireEvent.press(screen.getByText("Save event"));
    expect(await screen.findByText(/Jo is busy/)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Acknowledge this overlap"));
    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: "changed-token",
      }),
    );
  });

  it("discards a pending manual check after the event time changes", async () => {
    const pending = deferred<CalendarAvailabilityResponse>();
    const fresh: CalendarAvailabilityResponse = {
      ...clearAvailability,
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child-sam",
          start: "2026-12-19T18:00",
          end: "2026-12-19T19:00",
          timezone: "Europe/Berlin",
          severity: "warning",
          reason: "tentative",
          label: "Fresh tentative overlap",
        },
      ],
      conflict_acknowledgement_token: "fresh-token",
    };
    const availability = jest
      .mocked(apiClient.calendarAvailability)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(fresh);
    renderEditor();

    fireEvent.press(screen.getByText("Check availability"));
    await waitFor(() => expect(availability).toHaveBeenCalledTimes(1));
    fireEvent.changeText(screen.getByLabelText("Starts"), "2026-12-19T18:00");
    fireEvent.changeText(screen.getByLabelText("Ends"), "2026-12-19T19:00");
    await act(async () => {
      pending.resolve({
        ...clearAvailability,
        conflicts: [
          {
            subject_kind: "member",
            subject_id: "child-sam",
            start: "2026-12-19T15:30",
            end: "2026-12-19T16:30",
            timezone: "Europe/Berlin",
            severity: "blocking",
            reason: "busy",
            label: "Stale blocking overlap",
          },
        ],
        conflict_acknowledgement_token: "stale-token",
      });
      await pending.promise;
    });

    expect(screen.queryByText(/Stale blocking overlap.*Sam/)).toBeNull();
    expect(screen.queryByText(/15:30.*16:30/)).toBeNull();
    expect(screen.queryByRole("button", { name: /acknowledge/i })).toBeNull();
    fireEvent.press(await screen.findByText("Check availability"));
    expect(
      await screen.findByText(/Fresh tentative overlap.*Sam.*18:00.*19:00/),
    ).toBeTruthy();
    expect(availability).toHaveBeenLastCalledWith(
      expect.objectContaining({
        proposed_candidate: expect.objectContaining({
          time: expect.objectContaining({
            start: "2026-12-19T18:00",
            end: "2026-12-19T19:00",
          }),
        }),
      }),
    );
  });

  it("does not present incomplete empty coverage as conflict-free or save it", async () => {
    jest.mocked(apiClient.calendarAvailability).mockResolvedValue({
      conflicts: [],
      alternatives: [],
      checked_horizon: {
        start: "2026-12-19",
        end: "2026-12-20",
        complete: false,
        occurrence_count: 0,
      },
      conflict_acknowledgement_token: "partial-token",
    });
    const create = jest
      .spyOn(apiClient, "calendarCreate")
      .mockRejectedValue(new Error("unexpected partial-coverage create"));
    renderEditor();

    fireEvent.changeText(screen.getByLabelText("Event title"), "Partial check");
    fireEvent.press(screen.getByText("Save event"));

    expect(await screen.findByText(/availability is incomplete/i)).toBeTruthy();
    expect(screen.queryByText(/no conflicts found/i)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps a redacted unknown conflict private and non-overridable", async () => {
    const unknown: CalendarAvailabilityResponse = {
      ...clearAvailability,
      conflicts: [
        {
          subject_kind: "member",
          start: "2026-12-19T15:30",
          end: "2026-12-19T16:30",
          timezone: "Europe/Berlin",
          severity: "unknown",
          reason: "availability_unknown",
          label: "Availability unknown",
        },
      ],
      conflict_acknowledgement_token: "must-not-authorize",
    };
    jest.mocked(apiClient.calendarAvailability).mockResolvedValue(unknown);
    const create = jest
      .spyOn(apiClient, "calendarCreate")
      .mockRejectedValue(new Error("unexpected redacted-conflict create"));
    renderEditor();

    fireEvent.changeText(screen.getByLabelText("Event title"), "Private check");
    fireEvent.press(screen.getByText("Check availability"));

    expect(
      await screen.findByText(/availability unknown.*private/i),
    ).toBeTruthy();
    expect(
      screen.queryByText(/availability unknown.*(?:Alex|Sam|Jo)/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /acknowledge/i })).toBeNull();
    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() =>
      expect(apiClient.calendarAvailability).toHaveBeenCalledTimes(2),
    );
    expect(create).not.toHaveBeenCalled();
    expect(
      screen.queryByText(/Review and acknowledge the blocking overlap/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /acknowledge/i })).toBeNull();
  });

  it("rejects a late availability result and all writes while refresh-locked", async () => {
    let resolveAvailability!: (value: CalendarAvailabilityResponse) => void;
    jest.mocked(apiClient.calendarAvailability).mockImplementationOnce(
      () =>
        new Promise<CalendarAvailabilityResponse>((resolve) => {
          resolveAvailability = resolve;
        }),
    );
    const create = jest.spyOn(apiClient, "calendarCreate");
    const alert = jest.spyOn(Alert, "alert");
    const onClose = jest.fn();
    const view = renderEditor({ onClose });
    fireEvent.changeText(
      await screen.findByLabelText("Event title"),
      "Keep this locked draft",
    );
    fireEvent.press(screen.getByText("Check availability"));
    await waitFor(() =>
      expect(apiClient.calendarAvailability).toHaveBeenCalledTimes(1),
    );

    view.rerender(editorTree({ onClose, writeLocked: true }));
    expect(screen.getByLabelText("Event title").props.value).toBe(
      "Keep this locked draft",
    );
    expect(screen.getByLabelText("Event title").props.editable).toBe(false);
    expect(
      screen.getByRole("button", { name: "Save event" }).props
        .accessibilityState,
    ).toEqual({ disabled: true });
    fireEvent.press(screen.getByRole("button", { name: "Save event" }));
    expect(create).not.toHaveBeenCalled();

    await act(async () => {
      resolveAvailability({
        ...clearAvailability,
        conflicts: [
          {
            subject_kind: "member",
            subject_id: "child-sam",
            start: "2026-12-19T15:30",
            end: "2026-12-19T16:30",
            timezone: "Europe/Berlin",
            severity: "blocking",
            reason: "busy",
            label: "Late protected conflict",
          },
        ],
      });
      await Promise.resolve();
    });
    expect(screen.queryByText(/Late protected conflict/)).toBeNull();
    fireEvent.press(screen.getByLabelText("Close event editor"));
    const discard = alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === "Discard");
    act(() => discard?.onPress?.());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reuses the reviewed token and exact mutation body after an uncertain response", async () => {
    const reviewed: CalendarAvailabilityResponse = {
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child-sam",
          start: "2026-12-19T15:30",
          end: "2026-12-19T16:30",
          timezone: "Europe/Berlin",
          severity: "blocking",
          reason: "busy",
          label: "Sam is busy",
        },
      ],
      alternatives: [],
      checked_horizon: {
        start: "2026-12-19",
        end: "2026-12-20",
        complete: true,
        occurrence_count: 1,
      },
      conflict_acknowledgement_token: "reviewed-token",
    };
    const laterPreview = deferred<CalendarAvailabilityResponse>();
    jest
      .mocked(apiClient.calendarAvailability)
      .mockResolvedValueOnce(reviewed)
      .mockReturnValueOnce(laterPreview.promise)
      .mockResolvedValue({
        ...reviewed,
        conflict_acknowledgement_token: "third-token-must-not-be-used",
      });
    const create = jest
      .spyOn(apiClient, "calendarCreate")
      .mockRejectedValueOnce(new Error("network dropped after commit"))
      .mockResolvedValue({
        result: { event, occurrence: undefined },
        operation_id: "server-create",
        replayed: true,
        affected_dates: ["2026-12-19"],
      });
    renderEditor();
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Conflict retry",
    );
    fireEvent.press(screen.getByText("Repeat and travel"));
    fireEvent.press(screen.getByText("Check availability"));
    await screen.findByText("Acknowledge this overlap");
    fireEvent.press(screen.getByText("Acknowledge this overlap"));
    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() =>
      expect(apiClient.calendarAvailability).toHaveBeenCalledTimes(2),
    );

    await act(async () => {
      laterPreview.resolve({
        ...reviewed,
        conflict_acknowledgement_token: "rotated-later-token",
      });
      await laterPreview.promise;
    });
    expect(
      await screen.findByText("network dropped after commit"),
    ).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: "reviewed-token",
      }),
    );

    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(apiClient.calendarAvailability).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0]);
  });

  it("loads an authorized event, previews recurrence impact, and updates only the chosen scope", async () => {
    const recurring = {
      ...event,
      recurrence: {
        frequency: "weekly" as const,
        interval: 1,
        weekdays: ["SA" as const],
        month_days: [],
        months: [],
        end: { kind: "never" as const },
        nonexistent_time: "skip" as const,
        ambiguous_time: "earlier" as const,
        short_month: "skip" as const,
        leap_day: "leap_years_only" as const,
        excluded_dates: [],
        additional_dates: [],
      },
    };
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValue({ event: recurring });
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const impact = jest
      .spyOn(apiClient, "calendarRecurrenceImpact")
      .mockResolvedValue({
        affected_dates: ["2026-12-19", "2026-12-26"],
        exception_count: 1,
        reminder_count: 2,
        unresolved_exception_keys: [],
        warnings: [],
      });
    const update = jest.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: { event: { ...recurring, title: "Later library club" } },
      operation_id: "update-op",
      replayed: false,
      affected_dates: ["2026-12-19", "2026-12-26"],
    });
    renderEditor({
      mode: {
        kind: "edit",
        eventId: "event-1",
        originalOccurrenceKey: "2026-12-19T15:30",
      },
    });
    await screen.findByDisplayValue("Library club");
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Later library club",
    );
    fireEvent.press(screen.getByText("Repeat and travel"));
    fireEvent.press(screen.getByText("This and following"));
    fireEvent.press(screen.getByText("Review recurrence changes"));
    await screen.findByText(/2 dates affected/);
    expect(impact).toHaveBeenCalledWith(
      "event-1",
      expect.objectContaining({ edit_scope: "following", expected_version: 4 }),
    );
    fireEvent.press(screen.getByText("Save changes"));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update).toHaveBeenCalledWith(
      "event-1",
      expect.objectContaining({
        expected_version: 4,
        edit_scope: "following",
        original_occurrence_key: "2026-12-19T15:30",
      }),
    );
  });

  it("updates a one-off event opened from a range without occurrence targeting", async () => {
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({ event });
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const update = jest.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: { event: { ...event, version: 5, title: "Library afternoon" } },
      operation_id: "update-one-off",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor({
      mode: {
        kind: "edit",
        eventId: event.id,
        originalOccurrenceKey: "2026-12-19T15:30",
      },
    });
    await screen.findByDisplayValue("Library club");
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Library afternoon",
    );
    fireEvent.press(screen.getByText("Save changes"));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(apiClient.calendarAvailability).toHaveBeenCalledWith(
      expect.objectContaining({
        exclude: {
          event_id: event.id,
          expected_version: event.version,
        },
      }),
    );
    expect(update).toHaveBeenCalledWith(
      event.id,
      expect.objectContaining({
        expected_version: event.version,
        edit_scope: "series",
        changes: expect.objectContaining({ title: "Library afternoon" }),
      }),
    );
    expect(update.mock.calls[0][1]).not.toHaveProperty(
      "original_occurrence_key",
    );
  });

  it("omits unavailable personal and linked fields from a non-creator update", async () => {
    const redacted = {
      ...event,
      created_by_member_id: "parent-other",
      private_notes: undefined,
      directions_url: undefined,
      meeting_url: undefined,
      reminder_rules: undefined,
      screen_publication: { mode: "title" as const },
      recurrence: {
        frequency: "weekly" as const,
        interval: 1,
        weekdays: ["SA" as const],
        month_days: [],
        months: [],
        end: { kind: "never" as const },
        nonexistent_time: "skip" as const,
        ambiguous_time: "earlier" as const,
        short_month: "skip" as const,
        leap_day: "leap_years_only" as const,
        excluded_dates: [],
        additional_dates: [],
      },
      school_link: {
        student_member_ids: ["child-sam"],
        subject_ids: [],
        attendance_backrefs: [],
      },
      source_links: [
        {
          kind: "recipe" as const,
          source_id: "41",
          label: "Tomato soup",
        },
      ],
      allowed_actions: ["view", "update"] as CalendarEvent["allowed_actions"],
    };
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValue({ event: redacted });
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const impact = jest
      .spyOn(apiClient, "calendarRecurrenceImpact")
      .mockResolvedValue({
        affected_dates: ["2026-12-19"],
        exception_count: 0,
        reminder_count: 0,
        unresolved_exception_keys: [],
        warnings: [],
      });
    const update = jest.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: {
        event: { ...redacted, version: 5, title: "Library afternoon" },
      },
      operation_id: "update-redacted",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor({ mode: { kind: "edit", eventId: event.id } });
    await screen.findByDisplayValue("Library club");
    fireEvent.press(screen.getByText("More details"));
    expect(screen.queryByLabelText("Private notes")).toBeNull();
    expect(screen.queryByLabelText("Directions link")).toBeNull();
    expect(screen.queryByLabelText("Meeting link")).toBeNull();
    expect(screen.queryByText("Reminders")).toBeNull();
    expect(screen.queryByText("Shared display")).toBeNull();
    expect(screen.queryByText("Show this plan on Attendance")).toBeNull();

    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Library afternoon",
    );
    fireEvent.press(screen.getByText("Repeat and travel"));
    fireEvent.press(screen.getByText("Review recurrence changes"));
    await waitFor(() => expect(impact).toHaveBeenCalledTimes(1));
    expect(impact.mock.calls[0][1].changes).toEqual({
      title: "Library afternoon",
    });
    fireEvent.press(screen.getByText("Save changes"));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        expected_version: redacted.version,
        edit_scope: "series",
        changes: { title: "Library afternoon" },
      }),
    );
    expect(update.mock.calls[0][1]).not.toHaveProperty(
      "original_occurrence_key",
    );
  });

  it("lets the creator explicitly clear available personal fields", async () => {
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({ event });
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const update = jest.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: {
        event: {
          ...event,
          version: 5,
          private_notes: undefined,
          reminder_rules: [],
        },
      },
      operation_id: "update-private",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor({ mode: { kind: "edit", eventId: event.id } });
    await screen.findByDisplayValue("Library club");
    fireEvent.press(screen.getByText("More details"));
    fireEvent.changeText(screen.getByLabelText("Private notes"), "");
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Library afternoon",
    );
    fireEvent.press(screen.getByText("Save changes"));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1].changes).toEqual(
      expect.objectContaining({
        title: "Library afternoon",
        private_notes: null,
      }),
    );
  });

  it("uses allowed_actions for read-only details and keeps RSVP available", async () => {
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({
      event: { ...event, allowed_actions: ["view", "rsvp"] },
    });
    const rsvp = jest.spyOn(apiClient, "calendarRsvp").mockResolvedValue({
      result: { event: { ...event, version: 5 } },
      operation_id: "rsvp-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    renderEditor({
      mode: { kind: "edit", eventId: "event-1" },
      canManage: false,
    });
    await screen.findByText("Central Library");
    expect(screen.queryByText("Save changes")).toBeNull();
    expect(screen.queryByLabelText("Event title")).toBeNull();
    fireEvent.press(screen.getByText("Going"));
    await waitFor(() => expect(rsvp).toHaveBeenCalled());
    expect(rsvp).toHaveBeenCalledWith("event-1", {
      operation_id: expect.any(String),
      expected_version: 4,
      original_occurrence_key: "2026-12-19T15:30",
      response: "going",
    });
  });

  it("uses the canonical one-off occurrence key when RSVP opens from a range", async () => {
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({
      event: { ...event, allowed_actions: ["view", "rsvp"] },
    });
    const rsvp = jest.spyOn(apiClient, "calendarRsvp").mockResolvedValue({
      result: { event: { ...event, version: 5 } },
      operation_id: "rsvp-range-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor({
      mode: {
        kind: "edit",
        eventId: event.id,
        originalOccurrenceKey: "2026-12-19T15:30",
      },
      canManage: false,
    });
    await screen.findByText("Central Library");
    fireEvent.press(screen.getByText("Maybe"));

    await waitFor(() => expect(rsvp).toHaveBeenCalledTimes(1));
    expect(rsvp).toHaveBeenCalledWith(event.id, {
      operation_id: expect.any(String),
      expected_version: event.version,
      original_occurrence_key: "2026-12-19T15:30",
      response: "maybe",
    });
  });

  it("RSVP targets the exact recurring occurrence opened from the range", async () => {
    const recurringEvent: CalendarEvent = {
      ...event,
      recurrence: defaultRecurrence("2026-12-19"),
      allowed_actions: ["view", "rsvp"],
    };
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValue({ event: recurringEvent });
    const rsvp = jest.spyOn(apiClient, "calendarRsvp").mockResolvedValue({
      result: { event: { ...recurringEvent, version: 5 } },
      operation_id: "rsvp-recurring-op",
      replayed: false,
      affected_dates: ["2026-12-26"],
    });

    renderEditor({
      mode: {
        kind: "edit",
        eventId: recurringEvent.id,
        originalOccurrenceKey: "2026-12-26T15:30",
      },
      canManage: false,
    });
    await screen.findByText("Central Library");
    fireEvent.press(screen.getByText("Going"));

    await waitFor(() => expect(rsvp).toHaveBeenCalledTimes(1));
    expect(rsvp).toHaveBeenCalledWith(recurringEvent.id, {
      operation_id: expect.any(String),
      expected_version: recurringEvent.version,
      original_occurrence_key: "2026-12-26T15:30",
      response: "going",
    });
  });

  it("normalizes an all-day RSVP occurrence key to local midnight", async () => {
    const allDayEvent: CalendarEvent = {
      ...event,
      time: {
        all_day: true,
        start: "2026-12-19",
        end: "2026-12-20",
        timezone: "Europe/Berlin",
      },
      allowed_actions: ["view", "rsvp"],
    };
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValue({ event: allDayEvent });
    const rsvp = jest.spyOn(apiClient, "calendarRsvp").mockResolvedValue({
      result: { event: { ...allDayEvent, version: 5 } },
      operation_id: "rsvp-all-day-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor({
      mode: { kind: "edit", eventId: allDayEvent.id },
      canManage: false,
    });
    await screen.findByText("Central Library");
    fireEvent.press(screen.getByText("Can’t go"));

    await waitFor(() => expect(rsvp).toHaveBeenCalledTimes(1));
    expect(rsvp).toHaveBeenCalledWith(allDayEvent.id, {
      operation_id: expect.any(String),
      expected_version: allDayEvent.version,
      original_occurrence_key: "2026-12-19T00:00",
      response: "declined",
    });
  });

  it("returns the canonical deleted identity for immediate undo", async () => {
    const originalOccurrenceKey = "2026-12-19T15:30";
    const recurringEvent = {
      ...event,
      recurrence: defaultRecurrence("2026-12-19"),
      allowed_actions: [...event.allowed_actions, "delete" as const],
    };
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({
      event: recurringEvent,
    });
    const remove = jest.spyOn(apiClient, "calendarDelete").mockResolvedValue({
      result: {
        event_id: "detached-occurrence",
        version: 17,
        edit_scope: "occurrence",
        original_occurrence_key: originalOccurrenceKey,
        deleted_at: "2026-12-19T10:00:00Z",
        recoverable_until: "2027-01-18T10:00:00Z",
      },
      operation_id: "delete-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    const alert = jest
      .spyOn(Alert, "alert")
      .mockImplementation(() => undefined);
    const onSaved = jest.fn();
    renderEditor({
      mode: {
        kind: "edit",
        eventId: recurringEvent.id,
        originalOccurrenceKey,
      },
      onSaved,
    });
    await screen.findByText("Move to trash");
    fireEvent.press(screen.getByText("Move to trash"));
    const confirm = alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === "Move to trash");
    act(() => confirm?.onPress?.());

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    expect(remove).toHaveBeenCalledWith(
      recurringEvent.id,
      expect.objectContaining({
        expected_version: recurringEvent.version,
        edit_scope: "occurrence",
        original_occurrence_key: originalOccurrenceKey,
      }),
    );
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "detached-occurrence",
        originalOccurrenceKey,
        deleted: {
          restore: {
            event_id: "detached-occurrence",
            expected_version: 17,
            edit_scope: "occurrence",
            original_occurrence_key: originalOccurrenceKey,
          },
          recoverableUntil: "2027-01-18T10:00:00Z",
        },
      }),
    );
  });

  it("lets a child save privately or ask parents to share without publishing an event", async () => {
    const childMembers = members.map((member) => ({
      ...member,
      is_self: member.id === "child-sam",
      can_view: member.id === "child-sam",
      can_schedule: member.id === "child-sam",
    }));
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const request = jest
      .spyOn(apiClient, "calendarRequestCreate")
      .mockResolvedValue({
        result: {
          id: "request-1",
          version: 1,
          kind: "new_event",
          state: "pending",
          requester_member: {
            id: "child-sam",
            display_name: "Sam",
            accent: "#d98564",
          },
          proposal: {
            title: "Puzzle night",
            time: {
              all_day: false,
              start: "2026-12-19T15:30",
              end: "2026-12-19T16:30",
              timezone: "Europe/Berlin",
            },
            requested_scope: "selected",
            suggested_member_ids: ["child-sam"],
            needs_ride: false,
            private_fields_present: false,
          },
          created_at: "2026-12-18T12:00:00Z",
          updated_at: "2026-12-18T12:00:00Z",
          expires_at: "2026-12-19T15:30:00Z",
          allowed_actions: ["view", "withdraw"],
        },
        operation_id: "request-op",
        replayed: false,
        affected_dates: ["2026-12-19"],
      });
    const onClose = jest.fn();
    renderEditor({ members: childMembers, onClose });
    fireEvent.changeText(screen.getByLabelText("Event title"), "Puzzle night");
    fireEvent.press(screen.getByText("Whole family"));
    fireEvent.press(screen.getByText("Selected people"));
    fireEvent.press(screen.getByRole("button", { name: "Jo can view" }));
    fireEvent.press(screen.getByText("Ask to share"));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "new_event",
        proposal: expect.objectContaining({
          requested_scope: "selected",
          suggested_member_ids: ["child-sam", "child-jo"],
        }),
      }),
    );
    expect(request.mock.calls[0][0]).not.toHaveProperty("recurrence_scope");
    expect(request.mock.calls[0][0]).not.toHaveProperty(
      "original_occurrence_key",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps Save for me private even after choosing a sharing audience", async () => {
    const childMembers = members.map((member) => ({
      ...member,
      is_self: member.id === "child-sam",
      can_view: member.id === "child-sam",
      can_schedule: member.id === "child-sam",
    }));
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: {
        event: {
          ...event,
          scope: "personal",
          created_by_member_id: "child-sam",
          organizer_member_id: "child-sam",
          viewers: [],
        },
      },
      operation_id: "personal-create",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    const request = jest.spyOn(apiClient, "calendarRequestCreate");

    renderEditor({ members: childMembers });
    fireEvent.changeText(screen.getByLabelText("Event title"), "Puzzle night");
    fireEvent.press(screen.getByText("Whole family"));
    fireEvent.press(screen.getByText("Save for me"));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(request).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0].event).toEqual(
      expect.objectContaining({
        scope: "personal",
        viewer_member_ids: [],
        participants: [{ member_id: "child-sam", role: "required" }],
      }),
    );
  });

  it("allows a child to propose a change from a shared read-only event", async () => {
    const childMembers = members.map((member) => ({
      ...member,
      is_self: member.id === "child-sam",
      can_view: member.id === "child-sam",
      can_schedule: member.id === "child-sam",
    }));
    const shared = {
      ...event,
      created_by_member_id: "parent-alex",
      private_notes: undefined,
      directions_url: undefined,
      meeting_url: undefined,
      reminder_rules: undefined,
      allowed_actions: [
        "view",
        "request_change",
      ] as CalendarEvent["allowed_actions"],
    };
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({ event: shared });
    const update = jest.spyOn(apiClient, "calendarUpdate");
    const request = jest
      .spyOn(apiClient, "calendarRequestCreate")
      .mockResolvedValue({
        result: {} as never,
        operation_id: "change-request",
        replayed: false,
        affected_dates: [],
      });

    renderEditor({
      members: childMembers,
      mode: {
        kind: "edit",
        eventId: shared.id,
        originalOccurrenceKey: "2026-12-19T15:30",
      },
    });
    await screen.findByDisplayValue("Library club");
    expect(screen.queryByText("Save changes")).toBeNull();
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Later library club",
    );
    fireEvent.press(screen.getByText("Whole family"));
    fireEvent.press(screen.getByText("Request a change"));

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(update).not.toHaveBeenCalled();
    expect(request.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        kind: "change_event",
        source_event_id: shared.id,
        source_event_version: shared.version,
        proposal: expect.objectContaining({
          title: "Later library club",
          requested_scope: "family",
          private_fields_present: false,
        }),
      }),
    );
    expect(request.mock.calls[0][0]).not.toHaveProperty("recurrence_scope");
    expect(request.mock.calls[0][0]).not.toHaveProperty(
      "original_occurrence_key",
    );
    const proposal = request.mock.calls[0][0].proposal;
    expect(typeof proposal.private_fields_present).toBe("boolean");
    expect(proposal).not.toHaveProperty("private_notes");
    expect(proposal).not.toHaveProperty("directions_url");
    expect(proposal).not.toHaveProperty("meeting_url");
  });

  it("applies a personal template while preserving the date, zone, audience, and private fields", async () => {
    jest.mocked(apiClient.calendarTemplates).mockResolvedValue({
      items: [
        {
          id: "template-workout",
          version: 3,
          name: "Workout",
          title: "Strength training",
          color: "#286a5b",
          tags: ["health", "gym"],
          all_day: false,
          duration_minutes: 90,
          reminder_rules: [{ kind: "none", channels: ["in_app"] }],
        },
      ],
    });
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event, occurrence: undefined },
      operation_id: "create-template-event",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    const alert = jest
      .spyOn(Alert, "alert")
      .mockImplementation(() => undefined);
    renderEditor();

    fireEvent.changeText(screen.getByLabelText("Event title"), "Private draft");
    fireEvent.press(screen.getByText("More details"));
    fireEvent.changeText(
      screen.getByLabelText("Private notes"),
      "Keep this private note",
    );
    await screen.findByText("Saved templates");
    fireEvent.press(screen.getByText("Saved templates"));
    await screen.findByRole("button", { name: "Workout template" });
    fireEvent.press(screen.getByRole("button", { name: "Workout template" }));
    fireEvent.press(screen.getByRole("button", { name: "Apply template" }));
    const replace = alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === "Replace fields");
    act(() => replace?.onPress?.());

    expect(screen.getByLabelText("Event title").props.value).toBe(
      "Strength training",
    );
    expect(screen.getByLabelText("Starts").props.value).toBe(
      "2026-12-19T15:30",
    );
    expect(screen.getByLabelText("Ends").props.value).toBe("2026-12-19T17:00");
    expect(screen.getByLabelText("Time zone").props.value).toBe(
      "Europe/Berlin",
    );
    expect(screen.getByLabelText("Private notes").props.value).toBe(
      "Keep this private note",
    );

    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0].event).toEqual(
      expect.objectContaining({
        title: "Strength training",
        color: "#286a5b",
        tags: ["health", "gym"],
        viewer_member_ids: ["child-sam"],
        private_notes: "Keep this private note",
        reminder_rules: [{ kind: "none", channels: ["in_app"] }],
        recurrence: null,
        time: {
          all_day: false,
          start: "2026-12-19T15:30",
          end: "2026-12-19T17:00",
          timezone: "Europe/Berlin",
        },
      }),
    );
  });

  it("saves a new template with a stable retry key and deletes its current version", async () => {
    const saved = {
      id: "template-quick",
      version: 4,
      name: "Quick plan",
      title: "Library visit",
      color: null,
      tags: [],
      all_day: false as const,
      duration_minutes: 60,
      reminder_rules: null,
    };
    const create = jest
      .spyOn(apiClient, "calendarTemplateCreate")
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue({
        result: saved,
        operation_id: "create-template",
        replayed: true,
        affected_dates: [],
      });
    const remove = jest
      .spyOn(apiClient, "calendarTemplateDelete")
      .mockResolvedValue({
        result: { id: saved.id, version: saved.version },
        operation_id: "delete-template",
        replayed: false,
        affected_dates: [],
      });
    const alert = jest
      .spyOn(Alert, "alert")
      .mockImplementation(() => undefined);
    renderEditor();

    fireEvent.changeText(screen.getByLabelText("Event title"), "Library visit");
    fireEvent.press(screen.getByText("Saved templates"));
    fireEvent.changeText(screen.getByLabelText("Template name"), "Quick plan");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save new template" }),
      ).toBeEnabled(),
    );
    fireEvent.press(screen.getByRole("button", { name: "Save new template" }));
    await screen.findByText("Offline");
    fireEvent.press(screen.getByRole("button", { name: "Save new template" }));
    await screen.findByRole("button", { name: "Quick plan template" });

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].operation_id).toBe(
      create.mock.calls[1][0].operation_id,
    );
    expect(create.mock.calls[1][0].template).toEqual({
      name: "Quick plan",
      title: "Library visit",
      color: null,
      tags: [],
      all_day: false,
      duration_minutes: 60,
      reminder_rules: null,
    });

    fireEvent.press(
      screen.getByRole("button", { name: "Quick plan template" }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Delete template" }));
    const confirmDelete = alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === "Delete template");
    act(() => confirmDelete?.onPress?.());
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    expect(remove).toHaveBeenCalledWith(saved.id, {
      operation_id: expect.any(String),
      expected_version: 4,
    });
  });

  it("labels an existing child personal-plan promotion as sharing", async () => {
    const childMembers = members.map((member) => ({
      ...member,
      is_self: member.id === "child-sam",
    }));
    const personal = {
      ...event,
      scope: "personal" as const,
      created_by_member_id: "child-sam",
      organizer_member_id: "child-sam",
      viewers: [{ member_id: "child-sam" }],
      allowed_actions: [
        "view",
        "request_change",
      ] as CalendarEvent["allowed_actions"],
    };
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValue({ event: personal });
    const request = jest
      .spyOn(apiClient, "calendarRequestCreate")
      .mockResolvedValue({
        result: {} as never,
        operation_id: "promote-op",
        replayed: false,
        affected_dates: [],
      });
    renderEditor({
      members: childMembers,
      mode: {
        kind: "edit",
        eventId: personal.id,
        originalOccurrenceKey: "2026-12-19T15:30",
      },
    });

    await screen.findByRole("header", { name: "Share personal plan" });
    fireEvent.press(
      screen.getByRole("button", { name: "Ask parents to share" }),
    );
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "promote_event",
        source_event_id: personal.id,
        source_event_version: personal.version,
        proposal: expect.objectContaining({
          private_fields_present: true,
        }),
      }),
    );
    expect(request.mock.calls[0][0]).not.toHaveProperty("recurrence_scope");
    expect(request.mock.calls[0][0]).not.toHaveProperty(
      "original_occurrence_key",
    );
    const promotionProposal = request.mock.calls[0][0].proposal;
    expect(typeof promotionProposal.private_fields_present).toBe("boolean");
    expect(promotionProposal).not.toHaveProperty("private_notes");
    expect(promotionProposal).not.toHaveProperty("directions_url");
    expect(promotionProposal).not.toHaveProperty("meeting_url");
  });

  it("loads authorized Homeschool subjects by name and keeps attendance separate", async () => {
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    jest.mocked(apiClient.listHomeschoolSubjects).mockResolvedValue([
      {
        id: 12,
        household_id: 7,
        name: "Natural Science",
        color: "#286a5b",
        active: true,
      },
    ]);
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event, occurrence: undefined },
      operation_id: "school-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    renderEditor();
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Museum field trip",
    );
    fireEvent.press(screen.getByText("More details"));
    await screen.findByText("Homeschool");
    fireEvent.press(
      screen.getByRole("button", { name: "Show this plan on Attendance" }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Sam student" }));
    fireEvent.press(screen.getByText("Natural Science"));
    expect(
      screen.getByText(/Attendance still requires its own save/),
    ).toBeTruthy();
    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0].event.school_link).toEqual({
      student_member_ids: ["child-sam"],
      subject_ids: ["12"],
    });
  });

  it("keeps event duplication distinct from saved templates", async () => {
    jest.spyOn(apiClient, "calendarEvent").mockResolvedValue({ event });
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const copied = {
      ...event,
      id: "event-copy",
      version: 1,
      title: "Library club copy",
    };
    const duplicate = jest
      .spyOn(apiClient, "calendarDuplicate")
      .mockResolvedValue({
        result: { event: copied },
        operation_id: "duplicate-op",
        replayed: false,
        affected_dates: ["2026-12-20"],
      });
    const onSaved = jest.fn();
    renderEditor({ mode: { kind: "edit", eventId: "event-1" }, onSaved });
    await screen.findByDisplayValue("Library club");
    fireEvent.press(screen.getByText("Duplicate event"));
    fireEvent.changeText(
      screen.getByLabelText("Copy starts"),
      "2026-12-20T15:30",
    );
    fireEvent.changeText(
      screen.getByLabelText("Copy ends"),
      "2026-12-20T17:00",
    );
    fireEvent.press(screen.getByText("Create duplicate"));
    await waitFor(() => expect(duplicate).toHaveBeenCalledTimes(1));
    expect(duplicate).toHaveBeenCalledWith(
      "event-1",
      expect.objectContaining({
        title: "Library club copy",
        time: {
          all_day: false,
          start: "2026-12-20T15:30",
          end: "2026-12-20T17:00",
          timezone: "Europe/Berlin",
        },
      }),
    );
    expect(onSaved).toHaveBeenCalledWith({
      eventId: "event-copy",
      originalOccurrenceKey: undefined,
      affectedDates: ["2026-12-20"],
    });
  });

  it("asks before discarding a changed draft from Close or native Back", () => {
    jest.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const close = jest.fn();
    const alert = jest
      .spyOn(Alert, "alert")
      .mockImplementation(() => undefined);
    renderEditor({ onClose: close });
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Unfinished plan",
    );
    fireEvent.press(screen.getByRole("button", { name: "Close event editor" }));
    act(() => screen.UNSAFE_getByType(Modal).props.onRequestClose());
    expect(alert).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
    const actions = alert.mock.calls[0]?.[2];
    const discard = actions?.find((button) => button.text === "Discard");
    act(() => discard?.onPress?.());
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("loads optional catalogs only after their details are opened and respects disabled grants", async () => {
    const resources = jest
      .spyOn(apiClient, "calendarResources")
      .mockResolvedValue({ items: [] });
    const recipes = jest.spyOn(apiClient, "listRecipes").mockResolvedValue([]);
    const discovery = jest
      .spyOn(apiClient, "listDiscoveryExplorations")
      .mockResolvedValue([]);
    const chores = jest.spyOn(apiClient, "listChores").mockResolvedValue([]);
    jest.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: true,
        },
      ],
    });
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event },
      operation_id: "plain-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor();
    expect(resources).not.toHaveBeenCalled();
    expect(apiClient.listHomeschoolSubjects).not.toHaveBeenCalled();
    expect(recipes).not.toHaveBeenCalled();
    expect(discovery).not.toHaveBeenCalled();
    expect(chores).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText("More details"));
    await screen.findByText("Homeschool linking is unavailable.");
    expect(
      screen.getByText("Chore reservations are unavailable."),
    ).toBeTruthy();
    expect(apiClient.listHomeschoolSubjects).not.toHaveBeenCalled();
    expect(recipes).not.toHaveBeenCalled();
    expect(discovery).not.toHaveBeenCalled();
    expect(chores).not.toHaveBeenCalled();

    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Ordinary calendar entry",
    );
    fireEvent.press(screen.getByText("Save event"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0].event).toEqual(
      expect.objectContaining({
        school_link: null,
        source_links: [],
      }),
    );
  });

  it("does not trust parent role or Homeschool grant without effective Calendar write", async () => {
    jest.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: false,
        },
        {
          key: "homeschool",
          name: "Homeschool",
          description: "",
          can_manage: true,
        },
      ],
    });
    renderEditor();
    fireEvent.press(screen.getByText("More details"));
    await screen.findByText("Homeschool linking is unavailable.");
    expect(apiClient.listHomeschoolSubjects).not.toHaveBeenCalled();
    expect(screen.queryByText("Show this plan on Attendance")).toBeNull();
  });

  it("adds only authorized named school and source catalog entries", async () => {
    jest
      .mocked(apiClient.calendarSourceOptions)
      .mockImplementation(async ({ kind }) => ({
        kind,
        options:
          kind === "discovery_activity"
            ? [
                {
                  kind,
                  source_id: "moon-phases",
                  title: "Moon phases",
                },
              ]
            : [
                {
                  kind,
                  source_id: "51",
                  title: "Water plants",
                },
              ],
      }));
    jest.spyOn(apiClient, "listRecipes").mockResolvedValue([
      {
        id: 41,
        household_id: 7,
        owner_user_id: 1,
        parent_recipe_id: null,
        title: "Tomato soup",
        description: "",
        photo_url: null,
        source_name: "",
        source_url: null,
        prep_minutes: null,
        cook_minutes: null,
        servings: null,
        yield_quantity: null,
        yield_unit: "",
        rating: null,
        favorite: false,
        notes: "",
        archived_at: null,
        categories: [],
        tags: [],
        ingredient_count: 0,
        feedback_summary: { average_rating: null, rating_count: 0 },
      },
    ]);
    jest.spyOn(apiClient, "calendarLayers").mockResolvedValue({
      items: [
        {
          id: "chore:51:child:21:2026-12-19",
          layer: "chores",
          date: "2026-12-19",
          end_date_exclusive: "2026-12-20",
          title: "Water plants",
          member_ids: ["child-sam"],
          status: "assigned",
          informational: true,
        },
      ],
      source_summaries: [{ layer: "chores", status: "complete", count: 1 }],
      next_cursor: null,
    });
    jest.mocked(apiClient.listHomeschoolSubjects).mockResolvedValue([
      {
        id: 12,
        household_id: 7,
        name: "Literature",
        color: "#286a5b",
        active: true,
      },
    ]);
    const create = jest.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event },
      operation_id: "catalog-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor();
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Learning afternoon",
    );
    fireEvent.press(screen.getByText("More details"));
    await screen.findByText("Moon phases");
    fireEvent.press(screen.getByText("Show this plan on Attendance"));
    fireEvent.press(screen.getByRole("button", { name: "Sam student" }));
    fireEvent.press(screen.getByText("Literature"));
    fireEvent.press(screen.getByText("Moon phases"));
    fireEvent.press(screen.getByText("Tomato soup"));
    fireEvent.press(screen.getByText("Water plants"));
    fireEvent.press(screen.getByText("Save event"));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(apiClient.calendarSourceOptions).toHaveBeenCalledWith({
      kind: "discovery_activity",
      selected_child_member_ids: ["child-sam"],
    });
    expect(apiClient.calendarSourceOptions).toHaveBeenCalledWith({
      kind: "chore_reservation",
      selected_child_member_ids: ["child-sam"],
    });
    expect(create.mock.calls[0][0].event).toEqual(
      expect.objectContaining({
        school_link: { student_member_ids: ["child-sam"], subject_ids: ["12"] },
        source_links: [
          { kind: "discovery_activity", source_id: "moon-phases" },
          { kind: "recipe", source_id: "41" },
          { kind: "chore_reservation", source_id: "51" },
        ],
      }),
    );
  });

  it("deliberately clears a school link while preserving a permitted source link", async () => {
    const linkedEvent: CalendarEvent = {
      ...event,
      allowed_actions: [...event.allowed_actions, "manage_school_link"],
      school_link: {
        student_member_ids: ["child-sam"],
        subject_ids: ["12"],
        attendance_backrefs: [],
      },
      source_links: [
        {
          kind: "recipe",
          source_id: "41",
          label: "Tomato soup",
        },
      ],
    };
    jest
      .spyOn(apiClient, "calendarEvent")
      .mockResolvedValue({ event: linkedEvent });
    jest.mocked(apiClient.listHomeschoolSubjects).mockResolvedValue([
      {
        id: 12,
        household_id: 7,
        name: "Literature",
        color: "#286a5b",
        active: true,
      },
    ]);
    const update = jest.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: {
        event: { ...linkedEvent, version: 5, school_link: undefined },
      },
      operation_id: "unlink-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });

    renderEditor({ mode: { kind: "edit", eventId: "event-1" } });
    await screen.findByDisplayValue("Library club");
    fireEvent.press(screen.getByText("More details"));
    await screen.findByRole("button", { name: "Tomato soup" });
    fireEvent.press(
      screen.getByRole("button", { name: "Show this plan on Attendance" }),
    );
    fireEvent.changeText(
      screen.getByLabelText("Event title"),
      "Library afternoon",
    );
    fireEvent.press(screen.getByText("Save changes"));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1].changes).toEqual(
      expect.objectContaining({
        school_link: null,
      }),
    );
    expect(update.mock.calls[0][1].changes).not.toHaveProperty("source_links");
  });

  it("creates, renames, and confirms retirement of shared resources with stable retries", async () => {
    const resource = {
      id: "resource-room",
      version: 1,
      name: "Study room",
      kind: "room" as const,
      active: true,
      allowed_actions: ["view", "manage"] as Array<"view" | "manage">,
    };
    jest
      .spyOn(apiClient, "calendarResources")
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({ items: [resource] });
    const createResource = jest
      .spyOn(apiClient, "calendarResourceCreate")
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue({
        result: resource,
        operation_id: "resource-create",
        replayed: true,
        affected_dates: [],
      });
    const updateResource = jest
      .spyOn(apiClient, "calendarResourceUpdate")
      .mockResolvedValue({
        result: { ...resource, version: 2, name: "Quiet room" },
        operation_id: "resource-update",
        replayed: false,
        affected_dates: [],
      });
    const deleteResource = jest
      .spyOn(apiClient, "calendarResourceDelete")
      .mockResolvedValue({
        result: { id: resource.id },
        operation_id: "resource-delete",
        replayed: false,
        affected_dates: [],
      });
    const alert = jest
      .spyOn(Alert, "alert")
      .mockImplementation(() => undefined);

    renderEditor();
    fireEvent.press(screen.getByText("Manage shared resources"));
    await screen.findByText("No shared resources yet.");
    fireEvent.changeText(screen.getByLabelText("Resource name"), "Study room");
    fireEvent.press(screen.getByText("Room"));
    fireEvent.press(screen.getByRole("button", { name: "Add resource" }));
    await screen.findByText("Offline");
    fireEvent.press(screen.getByRole("button", { name: "Add resource" }));
    await screen.findByText("Study room · room");
    expect(createResource).toHaveBeenCalledTimes(2);
    expect(createResource.mock.calls[0][0].operation_id).toBe(
      createResource.mock.calls[1][0].operation_id,
    );

    fireEvent.changeText(
      screen.getByLabelText("Rename Study room"),
      "Quiet room",
    );
    fireEvent.press(screen.getByText("Save resource name"));
    await waitFor(() =>
      expect(updateResource).toHaveBeenCalledWith(
        resource.id,
        expect.objectContaining({ expected_version: 1, name: "Quiet room" }),
      ),
    );
    fireEvent.press(screen.getByText("Retire Quiet room"));
    const buttons = alert.mock.calls.at(-1)?.[2];
    act(() => buttons?.find((button) => button.text === "Retire")?.onPress?.());
    await waitFor(() =>
      expect(deleteResource).toHaveBeenCalledWith(
        resource.id,
        expect.objectContaining({ expected_version: 2 }),
      ),
    );
  });

  it("drops catalog data on an editor or authentication change and ignores late results", async () => {
    jest.mocked(apiClient.calendarTemplates).mockResolvedValue({
      items: [
        {
          id: "template-private",
          version: 1,
          name: "Private plan",
          title: "Private plan",
          color: null,
          tags: [],
          all_day: true,
          duration_minutes: null,
          reminder_rules: null,
        },
      ],
    });
    const late =
      deferred<Awaited<ReturnType<typeof apiClient.calendarResources>>>();
    jest.spyOn(apiClient, "calendarResources").mockReturnValue(late.promise);
    const view = renderEditor();
    fireEvent.press(screen.getByText("Saved templates"));
    await screen.findByRole("button", { name: "Private plan template" });
    fireEvent.press(screen.getByText("Manage shared resources"));
    await screen.findByText("Loading shared resources…");

    view.rerender(
      editorTree({
        mode: {
          kind: "create",
          seed: { date: "2026-12-20", memberIds: ["child-jo"] },
        },
      }),
    );
    await act(async () => {
      late.resolve({
        items: [
          {
            id: "late-room",
            version: 1,
            name: "Late room",
            kind: "room",
            active: true,
            allowed_actions: ["view", "manage"],
          },
        ],
      });
      await late.promise;
    });
    expect(screen.queryByText("Late room · room")).toBeNull();

    act(() => apiClient.clearAuthentication());
    expect(screen.queryByText("Late room · room")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Private plan template" }),
    ).toBeNull();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
