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
import { useState } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { apiClient } from "../../api/client";
import type { AuthSessionResponse, FamilyModule } from "../../api/models";
import { ModuleAccessProvider } from "../../modules/ModuleAccessContext";
import { CalendarScreen } from "./CalendarScreen";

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

const members = [
  {
    id: "parent-alex",
    kind: "parent" as const,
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
    kind: "child" as const,
    display_name: "Sam",
    accent: "#d98564",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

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
  participant_member_ids: ["child-sam"],
  viewer_member_ids: ["child-sam"],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event" as const],
  allowed_actions: ["view" as const, "update" as const],
};

let setModulesForTest: ((modules: FamilyModule[]) => void) | undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function mount(reloadModules: () => Promise<FamilyModule[]>) {
  function Harness() {
    const [modules, setModules] = useState<FamilyModule[]>([calendarModule]);
    setModulesForTest = setModules;
    const calendarGrant = modules.find(({ key }) => key === "calendar") ?? null;
    return (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 24, bottom: 20, left: 0, right: 0 },
        }}
      >
        <ModuleAccessProvider module={calendarGrant}>
          <CalendarScreen
            initialIntent={{ date: "2026-12-18", kind: "calendar" }}
            modules={modules}
            onNavigate={jest.fn()}
            reloadModules={async () => {
              const next = await reloadModules();
              setModules(next);
              return next;
            }}
            session={session}
          />
        </ModuleAccessProvider>
      </SafeAreaProvider>
    );
  }
  return render(<Harness />);
}

describe("CalendarScreen draft continuity", () => {
  beforeEach(() => {
    setModulesForTest = undefined;
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members,
      timezone: "Europe/Berlin",
      default_member_id: "parent-alex",
    });
    jest.spyOn(apiClient, "calendarViews").mockResolvedValue({ items: [] });
    jest.spyOn(apiClient, "calendarRequests").mockResolvedValue({
      items: [],
      next_cursor: null,
    });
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
    jest.spyOn(apiClient, "calendarTemplates").mockResolvedValue({ items: [] });
    jest.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      ...session,
      csrf_token: "test",
    });
    jest.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [calendarModule],
    });
    jest.spyOn(apiClient, "listHomeschoolSubjects").mockResolvedValue([]);
    jest.spyOn(apiClient, "listDiscoveryChildren").mockResolvedValue([]);
    jest.spyOn(apiClient, "listDiscoveryExplorations").mockResolvedValue([]);
    jest.spyOn(apiClient, "listRecipes").mockResolvedValue([]);
    jest.spyOn(apiClient, "listChores").mockResolvedValue([]);
    jest
      .spyOn(apiClient, "calendarSourceOptions")
      .mockImplementation(async ({ kind }) => ({ kind, options: [] }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps title and notes mounted but write-locked until a same-session refresh recovers", async () => {
    const access =
      deferred<Awaited<ReturnType<typeof apiClient.getMyModules>>>();
    const reloadModules = jest.fn(async () => [calendarModule]);
    mount(reloadModules);
    await screen.findByText("Library club");
    fireEvent.press(screen.getByRole("button", { name: "Add event" }));
    fireEvent.changeText(
      await screen.findByLabelText("Event title"),
      "Keep this native draft",
    );
    fireEvent.press(screen.getByText("More details"));
    fireEvent.changeText(
      screen.getByLabelText("Shared notes"),
      "In-memory native working notes",
    );
    jest
      .mocked(apiClient.calendarRange)
      .mockRejectedValueOnce(new Error("range temporarily unavailable"));
    jest.mocked(apiClient.getMyModules).mockReturnValueOnce(access.promise);

    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.getByLabelText("Event title").props.value).toBe(
      "Keep this native draft",
    );
    expect(screen.getByLabelText("Shared notes").props.value).toBe(
      "In-memory native working notes",
    );
    expect(
      screen.getByRole("button", { name: "Save event" }).props
        .accessibilityState,
    ).toEqual({ disabled: true });
    expect(
      screen.getByLabelText("Close event editor").props.accessibilityState,
    ).toEqual({ disabled: false });

    await act(async () => {
      access.resolve({ modules: [calendarModule] });
      await access.promise;
    });
    expect(
      await screen.findByText(
        /Offline: showing the last complete calendar range/,
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText("Event title").props.value).toBe(
      "Keep this native draft",
    );

    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save event" }).props
          .accessibilityState,
      ).toEqual({ disabled: false }),
    );
    expect(screen.getByLabelText("Shared notes").props.value).toBe(
      "In-memory native working notes",
    );
    expect(reloadModules).not.toHaveBeenCalled();
  });

  it("clears the draft and rejects a late shell result after authoritative grant loss", async () => {
    const lateMembers =
      deferred<Awaited<ReturnType<typeof apiClient.calendarMembers>>>();
    const lateRequests =
      deferred<Awaited<ReturnType<typeof apiClient.calendarRequests>>>();
    mount(async () => [calendarModule]);
    await screen.findByText("Library club");
    fireEvent.press(screen.getByRole("button", { name: "Add event" }));
    fireEvent.changeText(
      await screen.findByLabelText("Event title"),
      "Must be cleared",
    );
    jest
      .mocked(apiClient.calendarMembers)
      .mockReturnValueOnce(lateMembers.promise);
    jest
      .mocked(apiClient.calendarRequests)
      .mockReturnValueOnce(lateRequests.promise);
    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(apiClient.calendarMembers).toHaveBeenCalledTimes(2),
    );

    act(() => setModulesForTest?.([]));
    await waitFor(() =>
      expect(screen.queryByLabelText("Event title")).toBeNull(),
    );
    expect(screen.queryByText("Library club")).toBeNull();

    await act(async () => {
      lateMembers.resolve({
        members,
        timezone: "Europe/Berlin",
        default_member_id: "parent-alex",
      });
      lateRequests.resolve({
        items: [
          {
            id: "late-request",
            version: 1,
            kind: "new_event",
            state: "pending",
            requester_member: {
              id: "child-sam",
              display_name: "Sam",
              accent: "#d98564",
            },
            proposal: {
              title: "Late private plan",
              time: {
                all_day: false,
                start: "2026-12-19T14:00",
                end: "2026-12-19T15:00",
                timezone: "Europe/Berlin",
              },
              requested_scope: "selected",
              suggested_member_ids: ["child-sam"],
              duration_minutes: 60,
              needs_ride: false,
              recurrence: null,
              private_fields_present: false,
            },
            created_at: "2026-12-18T10:00:00Z",
            updated_at: "2026-12-18T10:00:00Z",
            expires_at: "2026-12-19T14:00:00Z",
            allowed_actions: ["view", "decide"],
          },
        ],
        next_cursor: null,
      });
      await lateMembers.promise;
      await lateRequests.promise;
    });
    expect(screen.queryByText("Library club")).toBeNull();
    expect(screen.queryByRole("button", { name: "Requests (1)" })).toBeNull();
    act(() => setModulesForTest?.([calendarModule]));
    expect(screen.queryByLabelText("Event title")).toBeNull();
  });
});
