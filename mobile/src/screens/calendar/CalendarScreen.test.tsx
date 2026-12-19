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
  within,
} from "@testing-library/react-native";
import type { CalendarRequest } from "@family-manager/family-api/models/calendar";
import { AppState } from "react-native";

import { ApiClientError, apiClient } from "../../api/client";
import type { AuthSessionResponse, FamilyModule } from "../../api/models";
import { ModuleAccessProvider } from "../../modules/ModuleAccessContext";

jest.mock("../../features/calendar/editor/CalendarEventEditor", () => ({
  CalendarEventEditor: ({
    mode,
    onSaved,
  }: {
    mode: { kind: string };
    onSaved(input: unknown): void;
  }) => {
    const { Pressable, Text } =
      jest.requireActual<typeof import("react-native")>("react-native");
    return (
      <>
        <Text>Editor mounted: {mode.kind}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            onSaved({
              deleted: {
                restore: {
                  event_id: "child-personal-event",
                  expected_version: 4,
                  edit_scope: "occurrence",
                  original_occurrence_key: "child-personal-key",
                },
                recoverableUntil: "2099-01-18T10:00:00Z",
              },
            })
          }
        >
          <Text>Simulate delete</Text>
        </Pressable>
      </>
    );
  },
}));

import { CalendarScreen } from "./CalendarScreen";

jest.setTimeout(30_000);

const session: AuthSessionResponse = {
  user: {
    id: 1,
    household_id: 7,
    email: "parent@example.test",
    role: "PARENT",
    is_household_owner: true,
  },
};
const calendarModule: FamilyModule = {
  key: "calendar",
  name: "Calendar",
  description: "Calendar",
  can_manage: true,
};
const homeschoolModule: FamilyModule = {
  key: "homeschool",
  name: "School",
  description: "School",
  can_manage: true,
};
const member = {
  id: "child-a",
  kind: "child" as const,
  display_name: "Mia",
  accent: "#d99a76",
  active_from: null,
  active_until: null,
  is_self: false,
  can_view: true,
  can_schedule: true,
};
const occurrence = {
  event_id: "event-1",
  event_version: 1,
  original_occurrence_key: "event-1@2026-12-18T10:00",
  original_start_local: "2026-12-18T10:00",
  display_start: "2026-12-18T10:00",
  display_end: "2026-12-18T11:00",
  display_start_date: "2026-12-18",
  display_end_date_exclusive: "2026-12-19",
  timezone: "Europe/Berlin",
  all_day: false,
  title: "Library club",
  scope: "selected" as const,
  status: "confirmed" as const,
  busy_mode: "busy" as const,
  tags: [],
  participant_member_ids: ["child-a"],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event" as const],
  allowed_actions: ["view" as const],
  school_link: {
    student_member_ids: ["child-a"],
    subject_ids: ["reading"],
    attendance_backrefs: [
      {
        child_id: "9",
        date: "2026-12-18",
        href: "/homeschool?attendance=2026-12-18&child=9",
        can_view: true,
        can_edit: true,
      },
    ],
  },
};

function mount(
  onNavigate = jest.fn(),
  options: {
    grant?: FamilyModule;
    initialIntent?: React.ComponentProps<
      typeof CalendarScreen
    >["initialIntent"];
    modules?: FamilyModule[];
    reloadModules?: () => Promise<FamilyModule[]>;
    session?: AuthSessionResponse;
  } = {},
) {
  const grant = options.grant ?? calendarModule;
  return {
    onNavigate,
    ...render(
      <ModuleAccessProvider module={grant}>
        <CalendarScreen
          initialIntent={
            options.initialIntent === undefined
              ? { date: "2026-12-18", kind: "calendar" }
              : options.initialIntent
          }
          modules={options.modules ?? [grant, homeschoolModule]}
          onNavigate={onNavigate}
          reloadModules={options.reloadModules}
          session={options.session ?? session}
        />
      </ModuleAccessProvider>,
    ),
  };
}

describe("CalendarScreen", () => {
  beforeEach(() => {
    jest.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [calendarModule],
    });
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [member],
      timezone: "Europe/Berlin",
      default_member_id: "child-a",
    });
    jest.spyOn(apiClient, "calendarViews").mockResolvedValue({ items: [] });
    jest
      .spyOn(apiClient, "calendarRequests")
      .mockResolvedValue({ items: [], next_cursor: null });
    jest.spyOn(apiClient, "calendarRange").mockResolvedValue({
      occurrences: [occurrence],
      source_summaries: [{ layer: "events", status: "complete", count: 1 }],
      coverage: {
        start: "2026-12-18",
        end: "2026-12-19",
        timezone: "Europe/Berlin",
        complete: true,
      },
      next_cursor: null,
    });
    jest.spyOn(apiClient, "calendarLayers").mockResolvedValue({
      items: [],
      source_summaries: [],
      next_cursor: null,
    });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("loads and follows household Today, preserves manual browsing, and does not fetch each minute", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-31T11:30:00Z"));
    jest.mocked(apiClient.calendarMembers).mockResolvedValue({
      members: [{ ...member, is_self: true }],
      timezone: "Pacific/Kiritimati",
      default_member_id: "child-a",
    });
    const appStateListeners: Array<
      Parameters<typeof AppState.addEventListener>[1]
    > = [];
    const removers: Array<ReturnType<typeof jest.fn>> = [];
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_event, listener) => {
        appStateListeners.push(listener);
        const remove = jest.fn();
        removers.push(remove);
        return { remove };
      });
    const childSession = {
      ...session,
      user: { ...session.user, role: "CHILD" as const, child_id: 9 },
    };
    const mounted = mount(jest.fn(), {
      initialIntent: null,
      session: childSession,
    });

    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          start: "2027-01-01",
          end: "2027-01-02",
          timezone: "Pacific/Kiritimati",
        }),
        expect.anything(),
      ),
    );
    const callsAtLoad = jest.mocked(apiClient.calendarRange).mock.calls.length;
    expect(
      jest
        .mocked(apiClient.calendarRange)
        .mock.calls.every(([query]) => query.start === "2027-01-01"),
    ).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(apiClient.calendarRange).toHaveBeenCalledTimes(callsAtLoad);

    fireEvent.press(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2026-12-31", end: "2027-01-01" }),
        expect.anything(),
      ),
    );
    jest.setSystemTime(new Date("2027-01-01T11:30:00Z"));
    act(() => appStateListeners.forEach((listener) => listener("active")));
    expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: "2026-12-31", end: "2027-01-01" }),
      expect.anything(),
    );

    fireEvent.press(screen.getByRole("button", { name: "Today" }));
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2027-01-02", end: "2027-01-03" }),
        expect.anything(),
      ),
    );
    mounted.unmount();
    expect(removers.length).toBeGreaterThan(0);
    expect(removers.every((remove) => remove.mock.calls.length === 1)).toBe(
      true,
    );
  });

  it("loads a real authorized calendar and opens the agreed editor import", async () => {
    mount();
    expect(
      await screen.findByRole(
        "button",
        { name: /Open Library club/ },
        { timeout: 10_000 },
      ),
    ).toBeTruthy();
    expect(apiClient.calendarRange).toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Add event" }));
    expect(screen.getByText("Editor mounted: create")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: /Open Library club/ }));
    expect(screen.getByText("Editor mounted: edit")).toBeTruthy();
  });

  it("reloads the authorized range before showing a different full-screen Focus preset", async () => {
    mount();
    await screen.findByText("Library club");
    fireEvent.press(screen.getByRole("button", { name: "Focus" }));
    expect(await screen.findByLabelText("Today calendar")).toBeTruthy();

    fireEvent.press(
      within(screen.getByLabelText("Calendar focus display")).getByRole(
        "button",
        { name: "Week" },
      ),
    );
    expect(screen.getByText("Loading this calendar range…")).toBeTruthy();
    expect(await screen.findByLabelText("Week calendar")).toBeTruthy();
    expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        start: "2026-12-13",
        end: "2026-12-20",
        timezone: "Europe/Berlin",
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("round-trips the exact authorized attendance child, date and occurrence", async () => {
    const { onNavigate } = mount();
    const attendance = await screen.findByRole(
      "button",
      { name: "Record attendance" },
      { timeout: 10_000 },
    );
    fireEvent.press(attendance);
    expect(onNavigate).toHaveBeenCalledWith({
      kind: "attendance",
      childId: "9",
      date: "2026-12-18",
      eventId: "event-1",
      returnOccurrenceKey: "event-1@2026-12-18T10:00",
      href: "/homeschool?attendance=2026-12-18&child=9",
    });
  });

  it("routes an attendance layer by its validated numeric child instead of its Calendar member UUID", async () => {
    jest.mocked(apiClient.calendarLayers).mockResolvedValue({
      items: [
        {
          id: "attendance-9",
          layer: "attendance",
          date: "2026-12-18",
          end_date_exclusive: "2026-12-19",
          title: "Science attendance",
          member_ids: ["child-a"],
          status: "present",
          informational: true,
          href: "/homeschool?attendance=2026-12-18&child=9",
        },
      ],
      source_summaries: [{ layer: "attendance", status: "complete", count: 1 }],
      next_cursor: null,
    });
    const { onNavigate } = mount();
    await screen.findByText("Library club");
    fireEvent.press(screen.getByRole("button", { name: "Filters" }));
    fireEvent.press(screen.getByRole("button", { name: "Attendance" }));
    fireEvent.press(
      await screen.findByRole("button", {
        name: "attendance: Science attendance",
      }),
    );

    expect(onNavigate).toHaveBeenCalledWith({
      kind: "attendance",
      childId: "9",
      date: "2026-12-18",
      href: "/homeschool?attendance=2026-12-18&child=9",
    });
  });

  it("loads Attendance only when explicitly enabled and keeps events on a scoped layer failure", async () => {
    jest
      .mocked(apiClient.calendarLayers)
      .mockRejectedValueOnce(new Error("school offline"));
    mount();
    await screen.findByText("Library club");
    fireEvent.press(screen.getByRole("button", { name: "Filters" }));
    fireEvent.press(screen.getByRole("button", { name: "Attendance" }));
    await waitFor(() => expect(apiClient.calendarLayers).toHaveBeenCalled());
    expect(
      await screen.findByText(/Some calendar layers are unavailable/),
    ).toBeTruthy();
    expect(screen.getByText("Library club")).toBeTruthy();
  });

  it("lets a child submit a private parent-reviewed sharing request", async () => {
    jest.spyOn(apiClient, "calendarRequestCreate").mockResolvedValue({
      result: {} as never,
      operation_id: "op",
      replayed: false,
      affected_dates: ["2026-12-20"],
    });
    const childSession = {
      ...session,
      user: { ...session.user, role: "CHILD" as const, child_id: 9 },
    };
    const childGrant = { ...calendarModule, can_manage: true };
    jest.mocked(apiClient.calendarMembers).mockResolvedValue({
      members: [{ ...member, is_self: true }],
      timezone: "Europe/Berlin",
      default_member_id: "child-a",
    });
    mount(jest.fn(), {
      grant: childGrant,
      modules: [childGrant],
      session: childSession,
    });
    await screen.findByRole(
      "button",
      { name: /Open Library club/ },
      { timeout: 10_000 },
    );
    expect(screen.getByRole("button", { name: "Add event" })).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Requests" }));
    fireEvent.changeText(screen.getByLabelText("Request title"), "Skating");
    fireEvent.changeText(screen.getByLabelText("Request date"), "2026-12-20");
    fireEvent.press(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() =>
      expect(apiClient.calendarRequestCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "new_event",
          proposal: expect.objectContaining({
            title: "Skating",
            suggested_member_ids: ["child-a"],
          }),
        }),
      ),
    );
  });

  it("shows a writable child immediate Undo but never parent Trash, and hides Undo while writes are stale", async () => {
    const childSession = {
      ...session,
      user: { ...session.user, role: "CHILD" as const, child_id: 9 },
    };
    const childGrant = { ...calendarModule, can_manage: true };
    mount(jest.fn(), {
      grant: childGrant,
      modules: [childGrant],
      session: childSession,
    });
    await screen.findByText("Library club");
    fireEvent.press(screen.getByRole("button", { name: "Add event" }));
    fireEvent.press(screen.getByRole("button", { name: "Simulate delete" }));
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Trash" })).toBeNull();

    let resolveRange!: (
      value: Awaited<ReturnType<typeof apiClient.calendarRange>>,
    ) => void;
    jest.mocked(apiClient.calendarRange).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRange = resolve;
        }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(),
    );
    await waitFor(() => expect(resolveRange).toEqual(expect.any(Function)));
    await act(async () => {
      resolveRange({
        occurrences: [occurrence],
        source_summaries: [{ layer: "events", status: "complete", count: 1 }],
        coverage: {
          start: "2026-12-18",
          end: "2026-12-19",
          timezone: "Europe/Berlin",
          complete: true,
        },
        next_cursor: null,
      });
    });
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Trash" })).toBeNull();
  });

  it.each([
    [
      "parent",
      { ...session, user: { ...session.user, role: "PARENT" as const } },
    ],
    [
      "child",
      {
        ...session,
        user: { ...session.user, role: "CHILD" as const, child_id: 9 },
      },
    ],
  ])(
    "keeps a view-only %s read-only even when the roster can schedule",
    async (_label, actor) => {
      const viewOnlyGrant = { ...calendarModule, can_manage: false };
      jest.mocked(apiClient.calendarMembers).mockResolvedValue({
        members: [
          {
            ...member,
            is_self: actor.user.role === "CHILD",
            can_schedule: true,
          },
        ],
        timezone: "Europe/Berlin",
        default_member_id: "child-a",
      });
      mount(jest.fn(), {
        grant: viewOnlyGrant,
        modules: [viewOnlyGrant],
        session: actor,
      });

      expect(
        await screen.findByText(
          "View-only calendar. Management controls are hidden.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Add event" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Files" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Trash" })).toBeNull();
      fireEvent.press(
        await screen.findByRole("button", { name: /Open Library club/ }),
      );
      expect(screen.queryByText("Editor mounted: edit")).toBeNull();

      fireEvent.press(screen.getByRole("button", { name: "Requests" }));
      expect(screen.queryByLabelText("Request title")).toBeNull();
      fireEvent.press(screen.getByRole("button", { name: "Done" }));
      fireEvent.press(screen.getByRole("button", { name: "Saved views" }));
      expect(screen.queryByLabelText("View name")).toBeNull();
    },
  );

  it("loads all consecutive range pages without duplicate calendar tiles", async () => {
    jest
      .mocked(apiClient.calendarRange)
      .mockResolvedValueOnce({
        occurrences: [occurrence],
        source_summaries: [{ layer: "events", status: "complete", count: 2 }],
        coverage: {
          start: "2026-12-18",
          end: "2026-12-19",
          timezone: "Europe/Berlin",
          complete: false,
        },
        next_cursor: "range-next",
      })
      .mockResolvedValueOnce({
        occurrences: [
          occurrence,
          { ...occurrence, event_id: "event-2", title: "Pool practice" },
        ],
        source_summaries: [{ layer: "events", status: "complete", count: 2 }],
        coverage: {
          start: "2026-12-18",
          end: "2026-12-19",
          timezone: "Europe/Berlin",
          complete: true,
        },
        next_cursor: null,
      });

    mount();
    expect(await screen.findByText("Pool practice")).toBeTruthy();
    expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: "range-next",
      }),
      expect.anything(),
    );
    expect(screen.getAllByText("Library club")).toHaveLength(1);
  });

  it("loads consecutive layer and request-queue pages", async () => {
    jest
      .mocked(apiClient.calendarLayers)
      .mockResolvedValueOnce({
        items: [
          {
            id: "attendance-1",
            layer: "attendance",
            date: "2026-12-18",
            end_date_exclusive: "2026-12-19",
            title: "Math attendance",
            member_ids: ["child-a"],
            status: "planned",
            informational: true,
          },
        ],
        source_summaries: [
          { layer: "attendance", status: "complete", count: 2 },
        ],
        next_cursor: "layer-next",
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: "attendance-2",
            layer: "attendance",
            date: "2026-12-18",
            end_date_exclusive: "2026-12-19",
            title: "Reading attendance",
            member_ids: ["child-a"],
            status: "planned",
            informational: true,
          },
        ],
        source_summaries: [
          { layer: "attendance", status: "complete", count: 2 },
        ],
        next_cursor: null,
      });
    jest
      .mocked(apiClient.calendarRequests)
      .mockResolvedValueOnce({
        items: [requestForTest("request-1", "Skating")],
        next_cursor: "request-next",
      })
      .mockResolvedValueOnce({
        items: [requestForTest("request-2", "Swimming")],
        next_cursor: null,
      });

    mount();
    await screen.findByText("Library club");
    fireEvent.press(screen.getByRole("button", { name: "Filters" }));
    fireEvent.press(screen.getByRole("button", { name: "Mia" }));
    fireEvent.press(screen.getByRole("button", { name: "Only these people" }));
    fireEvent.press(screen.getByRole("button", { name: "Attendance" }));
    expect(await screen.findByText("Math attendance")).toBeTruthy();
    expect(await screen.findByText("Reading attendance")).toBeTruthy();
    expect(apiClient.calendarLayers).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: "layer-next",
        member_ids: ["child-a"],
        member_match: "only",
      }),
      expect.anything(),
    );
    expect(
      jest
        .mocked(apiClient.calendarLayers)
        .mock.calls.every(([query]) => query.member_match === "only"),
    ).toBe(true);

    fireEvent.press(screen.getByRole("button", { name: "Requests (2)" }));
    expect(await screen.findByText("Skating")).toBeTruthy();
    expect(screen.getByText("Swimming")).toBeTruthy();
    expect(apiClient.calendarRequests).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "request-next" }),
    );
  });

  it("loads every search page and ignores a late result from an older search", async () => {
    let resolveMuseum!: (value: {
      items: Array<typeof occurrence>;
      next_cursor: null;
    }) => void;
    const museum = new Promise<{
      items: Array<typeof occurrence>;
      next_cursor: null;
    }>((resolve) => {
      resolveMuseum = resolve;
    });
    jest
      .spyOn(apiClient, "calendarSearch")
      .mockImplementation(async (query) => {
        if (query.q === "museum") return museum;
        if (!query.cursor)
          return {
            items: [
              { ...occurrence, event_id: "park-1", title: "Park picnic" },
            ],
            next_cursor: "search-next",
          };
        return {
          items: [{ ...occurrence, event_id: "park-2", title: "Park walk" }],
          next_cursor: null,
        };
      });
    mount();
    await screen.findByText("Library club");
    fireEvent.changeText(screen.getByLabelText("Search calendar"), "museum");
    fireEvent.press(screen.getByRole("button", { name: "Search" }));
    fireEvent.changeText(screen.getByLabelText("Search calendar"), "park");
    fireEvent.press(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Park picnic")).toBeTruthy();
    expect(await screen.findByText("Park walk")).toBeTruthy();
    await act(async () =>
      resolveMuseum({
        items: [{ ...occurrence, event_id: "museum", title: "Museum visit" }],
        next_cursor: null,
      }),
    );
    expect(screen.queryByText("Museum visit")).toBeNull();
  });

  it("retains the last complete range offline, disables writes, and recovers after reconnect", async () => {
    let appStateListener:
      | Parameters<typeof AppState.addEventListener>[1]
      | undefined;
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_type, listener) => {
        appStateListener = listener;
        return { remove: jest.fn() };
      });
    mount();
    await screen.findByText("Library club");
    jest
      .mocked(apiClient.calendarRange)
      .mockRejectedValueOnce(new Error("network unavailable"));
    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    expect(
      await screen.findByText(
        /Offline: showing the last complete calendar range/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Library club")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add event" })).toBeNull();
    await screen.findByRole("button", { name: "Refresh" });

    jest.mocked(apiClient.calendarRange).mockResolvedValueOnce({
      occurrences: [occurrence],
      source_summaries: [{ layer: "events", status: "complete", count: 1 }],
      coverage: {
        start: "2026-12-18",
        end: "2026-12-19",
        timezone: "Europe/Berlin",
        complete: true,
      },
      next_cursor: null,
    });
    const memberCalls = jest.mocked(apiClient.calendarMembers).mock.calls
      .length;
    const rangeCalls = jest.mocked(apiClient.calendarRange).mock.calls.length;
    act(() => appStateListener?.("active"));
    await waitFor(() =>
      expect(
        jest.mocked(apiClient.calendarMembers).mock.calls.length,
      ).toBeGreaterThan(memberCalls),
    );
    await waitFor(() =>
      expect(
        jest.mocked(apiClient.calendarRange).mock.calls.length,
      ).toBeGreaterThan(rangeCalls),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(/Offline: showing the last complete calendar range/),
      ).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Add event" })).toBeTruthy();
  });

  it("clears protected data and write actions when access is revoked", async () => {
    mount();
    await screen.findByText("Library club");
    jest.mocked(apiClient.calendarRange).mockRejectedValueOnce(
      new ApiClientError(403, "Forbidden", {
        error: { code: "forbidden", message: "Forbidden" },
      }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    expect(
      await screen.findByText(
        "Calendar access changed. Reload your account access to continue.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Library club")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add event" })).toBeNull();
  });

  it("discards protected state when a later range page is denied", async () => {
    mount();
    await screen.findByText("Library club");
    jest
      .mocked(apiClient.calendarRange)
      .mockResolvedValueOnce({
        occurrences: [occurrence],
        source_summaries: [{ layer: "events", status: "complete", count: 2 }],
        coverage: {
          start: "2026-12-18",
          end: "2026-12-19",
          timezone: "Europe/Berlin",
          complete: false,
        },
        next_cursor: "later",
      })
      .mockRejectedValueOnce(new ApiClientError(403, "Forbidden", null));
    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    expect(
      await screen.findByText(
        "Calendar access changed. Reload your account access to continue.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Library club")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add event" })).toBeNull();
  });

  it("refreshes grants, roster, requests, and range before restoring writes", async () => {
    const grants = jest.mocked(apiClient.getMyModules);
    const reloadModules = jest.fn(async () => [calendarModule]);
    mount(jest.fn(), { reloadModules });
    await screen.findByText("Library club");
    const membersBefore = jest.mocked(apiClient.calendarMembers).mock.calls
      .length;
    const requestsBefore = jest.mocked(apiClient.calendarRequests).mock.calls
      .length;
    const rangesBefore = jest.mocked(apiClient.calendarRange).mock.calls.length;
    const grantsBefore = grants.mock.calls.length;

    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(grants.mock.calls.length).toBeGreaterThan(grantsBefore),
    );
    expect(reloadModules).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        jest.mocked(apiClient.calendarMembers).mock.calls.length,
      ).toBeGreaterThan(membersBefore),
    );
    expect(
      jest.mocked(apiClient.calendarRequests).mock.calls.length,
    ).toBeGreaterThan(requestsBefore);
    await waitFor(() =>
      expect(
        jest.mocked(apiClient.calendarRange).mock.calls.length,
      ).toBeGreaterThan(rangesBefore),
    );
    expect(screen.getByRole("button", { name: "Add event" })).toBeTruthy();
  });

  it("blocks a partially removed saved-view selection until an explicit reset", async () => {
    jest.spyOn(apiClient, "calendarSearch").mockResolvedValue({
      items: [
        { ...occurrence, event_id: "search-result", title: "Search result" },
      ],
      next_cursor: null,
    });
    jest.mocked(apiClient.calendarViews).mockResolvedValue({
      items: [
        {
          id: "removed-view",
          version: 1,
          name: "Removed member",
          mode: "today",
          timezone: "Europe/Berlin",
          week_start: "SU",
          time_format: "12h",
          filter: {
            ...defaultFilterForTest(),
            member_ids: ["child-a", "child:removed"],
            member_match: "only",
          },
        },
      ],
    });
    mount();
    await screen.findByText("Library club");
    fireEvent.changeText(screen.getByLabelText("Search calendar"), "result");
    fireEvent.press(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Search result")).toBeTruthy();
    const rangeCalls = jest.mocked(apiClient.calendarRange).mock.calls.length;
    fireEvent.press(screen.getByRole("button", { name: "Saved views" }));
    fireEvent.press(
      await screen.findByRole("button", { name: "Apply Removed member" }),
    );
    expect(screen.queryByText("Search result")).toBeNull();
    expect(
      await screen.findByText(/selected person is no longer available/i),
    ).toBeTruthy();
    expect(jest.mocked(apiClient.calendarRange).mock.calls).toHaveLength(
      rangeCalls,
    );
    fireEvent.press(screen.getByRole("button", { name: "Filters" }));
    expect(
      await screen.findByText("Unavailable person (kept in filter)"),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Everyone" }));
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          filter: expect.objectContaining({ member_ids: [] }),
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
  });
});

function defaultFilterForTest() {
  return {
    member_ids: [],
    member_match: "any" as const,
    include_visible_to: false,
    layers: ["events" as const],
    scopes: [],
    tags: [],
    statuses: [],
    busy_modes: [],
    homeschool_only: false,
    show_completed_chores: false,
  };
}

function requestForTest(id: string, title: string): CalendarRequest {
  return {
    id,
    version: 1,
    kind: "new_event",
    state: "pending",
    requester_member: { id: "child-a", display_name: "Mia", accent: "#d99a76" },
    proposal: {
      title,
      time: {
        all_day: false,
        start: "2026-12-20T15:00",
        end: "2026-12-20T16:00",
        timezone: "Europe/Berlin",
      },
      requested_scope: "family",
      suggested_member_ids: ["child-a"],
      needs_ride: false,
      private_fields_present: false,
    },
    created_at: "2026-12-18T10:00:00Z",
    updated_at: "2026-12-18T10:00:00Z",
    expires_at: "2026-12-20T15:00:00Z",
    allowed_actions: ["view", "decide"],
  };
}
