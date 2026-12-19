import type {
  CalendarEvent,
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
  EventWrite,
} from "@family-manager/family-api";
import { act, renderHook } from "@testing-library/react";
import { vi } from "vitest";

import { apiClient } from "../../../api";
import type { CalendarEditorSubmit } from "../editor";
import { useCalendarPlanActions } from "./useCalendarPlanActions";

const members: CalendarMember[] = [
  {
    id: "child-self",
    kind: "child",
    display_name: "Sam",
    accent: "#123456",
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
    accent: "#654321",
    active_from: "2026-01-01",
    active_until: null,
    is_self: false,
    can_view: false,
    can_schedule: false,
  },
];

const write: EventWrite = {
  title: "Practice",
  scope: "selected",
  time: {
    all_day: false,
    start: "2027-01-08T14:00",
    end: "2027-01-08T15:00",
    timezone: "Europe/Berlin",
  },
  viewer_member_ids: ["child-self", "parent-alex"],
  participants: [{ member_id: "child-self", role: "required" }],
  guests: [],
  private_notes: "Keep this in my private copy",
  directions_url: "https://private.example/directions",
  meeting_url: "https://private.example/meeting",
  tags: [],
  busy_mode: "busy",
  recurrence: null,
  transport_legs: [],
  resource_reservations: [],
  reminder_rules: [
    { kind: "offset", amount: 10, unit: "minutes", channels: ["in_app"] },
  ],
  screen_publication: { mode: "safe_label", safe_label: "Busy" },
  source_links: [],
};

const weeklyRecurrence = {
  frequency: "weekly" as const,
  interval: 1,
  weekdays: ["FR" as const],
  month_days: [],
  months: [],
  end: { kind: "never" as const },
  nonexistent_time: "skip" as const,
  ambiguous_time: "earlier" as const,
  short_month: "skip" as const,
  leap_day: "leap_years_only" as const,
  excluded_dates: [],
  additional_dates: [],
};

function occurrence(
  event: CalendarEvent,
  version = event.version,
): CalendarOccurrence {
  return {
    event_id: event.id,
    event_version: version,
    original_occurrence_key: "2027-01-08T14:00",
  } as CalendarOccurrence;
}

function savedEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "event-1",
    version: 3,
    created_by_member_id: "child-self",
    organizer_member_id: "child-self",
    scope: "personal",
    title: "Practice",
    tags: [],
    status: "confirmed",
    busy_mode: "busy",
    time: write.time,
    recurrence: null,
    viewers: [],
    participants: [
      {
        member_id: "child-self",
        role: "required",
        response: "going",
      },
    ],
    guests: [],
    transport_legs: [],
    resource_reservations: [],
    reminder_rules: [],
    screen_publication: { mode: "hidden" },
    source_links: [],
    deleted_at: null,
    recoverable_until: null,
    allowed_actions: ["view", "update", "request_change"],
    ...overrides,
  };
}

function context(
  overrides: Partial<Parameters<typeof useCalendarPlanActions>[0]> = {},
): Parameters<typeof useCalendarPlanActions>[0] {
  return {
    anchor: "2027-01-08",
    editor: { mode: "create", date: "2027-01-08" },
    filter: {} as CalendarFilter,
    filterBlocked: false,
    members,
    mode: "week",
    range: { start: "2027-01-04", end: "2027-01-11" },
    role: "CHILD",
    search: "",
    timeFormat: "12h",
    timezone: "Europe/Berlin",
    viewName: "",
    weekStart: "MO",
    canParentManage: false,
    canWrite: true,
    loadRange: vi.fn().mockResolvedValue(undefined),
    loadSidebar: vi.fn().mockResolvedValue(undefined),
    refreshModuleAccess: vi.fn().mockResolvedValue(undefined),
    updateRoute: vi.fn(),
    setActionError: vi.fn(),
    setActionMessage: vi.fn(),
    setBusyAction: vi.fn(),
    setBusyRequestId: vi.fn(),
    setDetailError: vi.fn(),
    setDetailLoading: vi.fn(),
    setEditorBusy: vi.fn(),
    setEditorError: vi.fn(),
    setFilter: vi.fn().mockReturnValue(false),
    setModeState: vi.fn(),
    setRequestConflict: vi.fn(),
    setSearchParams: vi.fn(),
    setSearchResults: vi.fn(),
    setSearching: vi.fn(),
    setSelectedEvent: vi.fn(),
    setSelectedOccurrence: vi.fn(),
    setSelectedRequest: vi.fn(),
    setTimeFormat: vi.fn(),
    setViewName: vi.fn(),
    setViews: vi.fn(),
    setWeekStart: vi.fn(),
    onAccessLoss: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("calendar plan editor payloads", () => {
  it("sends the editor's partial changes instead of a redacted full event", async () => {
    const event = savedEvent({
      scope: "selected",
      created_by_member_id: "parent-alex",
      viewers: [{ member_id: "child-self" }],
      source_links: [
        { kind: "recipe", source_id: "private-source", label: "Dinner" },
      ],
      screen_publication: { mode: "safe_label", safe_label: "Busy" },
    });
    const update = vi.spyOn(apiClient, "calendarUpdate").mockResolvedValue({
      result: { event },
      operation_id: "update-op",
      replayed: false,
      affected_dates: ["2027-01-08"],
    });
    const c = context({
      role: "PARENT",
      editor: { mode: "edit", date: "2027-01-08", event },
    });
    const { result } = renderHook(() => useCalendarPlanActions(c));

    await act(async () => {
      await result.current.submitEditor({
        event: { ...write, title: "Practice updated" },
        changes: { title: "Practice updated" },
        expected_version: 3,
        edit_scope: "series",
      } as CalendarEditorSubmit);
    });

    expect(update).toHaveBeenCalledWith("event-1", {
      operation_id: expect.any(String),
      expected_version: 3,
      edit_scope: "series",
      original_occurrence_key: undefined,
      changes: { title: "Practice updated" },
      conflict_acknowledgement_token: undefined,
    });
  });

  it("replays one private create operation before retrying the same safe sharing request", async () => {
    const personal = savedEvent();
    const create = vi.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event: personal },
      operation_id: "personal-op",
      replayed: false,
      affected_dates: ["2027-01-08"],
    });
    const request = vi
      .spyOn(apiClient, "calendarRequestCreate")
      .mockRejectedValueOnce(new Error("Offline after private save"))
      .mockResolvedValue({
        result: {
          id: "request-1",
        } as Awaited<
          ReturnType<typeof apiClient.calendarRequestCreate>
        >["result"],
        operation_id: "request-op",
        replayed: false,
        affected_dates: ["2027-01-08"],
      });
    const c = context();
    const { result } = renderHook(() => useCalendarPlanActions(c));
    const input: CalendarEditorSubmit = {
      event: write,
      request_action: "ask_to_share",
    };

    await act(async () => {
      await expect(result.current.submitEditor(input)).rejects.toThrow(
        "Offline after private save",
      );
    });
    await act(async () => {
      await result.current.submitEditor(input);
    });

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].operation_id).toBe(
      create.mock.calls[1][0].operation_id,
    );
    expect(create.mock.calls[0][0].event).toEqual(
      expect.objectContaining({
        scope: "personal",
        viewer_member_ids: [],
        participants: [{ member_id: "child-self", role: "required" }],
        screen_publication: { mode: "hidden" },
        source_links: [],
      }),
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0].operation_id).toBe(
      request.mock.calls[1][0].operation_id,
    );
    expect(request.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        kind: "promote_event",
        source_event_id: "event-1",
        source_event_version: 3,
        proposal: expect.objectContaining({
          requested_scope: "selected",
          suggested_member_ids: ["child-self", "parent-alex"],
          private_fields_present: true,
        }),
      }),
    );
    expect(request.mock.calls[1][0]).not.toHaveProperty(
      "original_occurrence_key",
    );
    expect(request.mock.calls[1][0]).not.toHaveProperty("recurrence_scope");
    expect(request.mock.calls[1][0].proposal).not.toHaveProperty(
      "private_notes",
    );
    expect(request.mock.calls[1][0].proposal).not.toHaveProperty(
      "reminder_rules",
    );
  });

  it("targets a newly saved private recurring plan as the explicit series", async () => {
    const personal = savedEvent({ recurrence: weeklyRecurrence });
    const createdOccurrence = occurrence(personal);
    vi.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event: personal, occurrence: createdOccurrence },
      operation_id: "personal-series-op",
      replayed: false,
      affected_dates: ["2027-01-08"],
    });
    const request = vi
      .spyOn(apiClient, "calendarRequestCreate")
      .mockResolvedValue({
        result: { id: "request-series" } as never,
        operation_id: "request-series-op",
        replayed: false,
        affected_dates: ["2027-01-08"],
      });
    const { result } = renderHook(() => useCalendarPlanActions(context()));

    await act(async () => {
      await result.current.submitEditor({
        event: { ...write, recurrence: weeklyRecurrence },
        request_action: "ask_to_share",
      });
    });

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        source_event_id: personal.id,
        source_event_version: personal.version,
        original_occurrence_key: "2027-01-08T14:00",
        recurrence_scope: "series",
        proposal: expect.objectContaining({ recurrence: weeklyRecurrence }),
      }),
    );
  });

  it("targets an existing recurring occurrence exactly and fails closed when its version mismatches", async () => {
    const personal = savedEvent({ recurrence: weeklyRecurrence });
    const request = vi
      .spyOn(apiClient, "calendarRequestCreate")
      .mockResolvedValue({
        result: { id: "request-occurrence" } as never,
        operation_id: "request-occurrence-op",
        replayed: false,
        affected_dates: ["2027-01-08"],
      });
    const valid = context({
      editor: {
        mode: "edit",
        date: "2027-01-08",
        event: personal,
        occurrence: occurrence(personal),
      },
    });
    const validHook = renderHook(() => useCalendarPlanActions(valid));

    await act(async () => {
      await validHook.result.current.submitEditor({
        event: { ...write, recurrence: weeklyRecurrence },
        request_action: "ask_to_share",
        edit_scope: "occurrence",
      });
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        original_occurrence_key: "2027-01-08T14:00",
        recurrence_scope: "occurrence",
        proposal: expect.objectContaining({ recurrence: null }),
      }),
    );

    const stale = context({
      editor: {
        mode: "edit",
        date: "2027-01-08",
        event: personal,
        occurrence: occurrence(personal, personal.version - 1),
      },
    });
    const staleHook = renderHook(() => useCalendarPlanActions(stale));
    await act(async () => {
      await expect(
        staleHook.result.current.submitEditor({
          event: { ...write, recurrence: weeklyRecurrence },
          request_action: "ask_to_share",
          edit_scope: "occurrence",
        }),
      ).rejects.toThrow(/Reopen it/);
    });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
