import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  CalendarOccurrence,
  CalendarRequest,
} from "@family-manager/family-api";
import { MemoryRouter, useLocation } from "react-router-dom";

import App from "../App";
import { ApiClientError, apiClient } from "../api";

const membersResponse = {
  members: [
    {
      id: "parent:1",
      kind: "parent" as const,
      display_name: "Alex",
      accent: "#789788",
      active_from: null,
      active_until: null,
      is_self: true,
      can_view: true,
      can_schedule: true,
    },
    {
      id: "child:2",
      kind: "child" as const,
      display_name: "Sam",
      accent: "#d79572",
      active_from: null,
      active_until: null,
      is_self: false,
      can_view: true,
      can_schedule: true,
    },
  ],
  timezone: "Europe/Berlin",
  default_member_id: "parent:1",
};

const occurrence = {
  event_id: "event-1",
  event_version: 3,
  original_occurrence_key: "2026-12-18T15:30",
  original_start_local: "2026-12-18T15:30",
  display_start: "2026-12-18T15:30",
  display_end: "2026-12-18T17:00",
  display_start_date: "2026-12-18",
  display_end_date_exclusive: "2026-12-19",
  timezone: "Europe/Berlin",
  all_day: false,
  title: "Library club",
  scope: "selected" as const,
  status: "confirmed" as const,
  busy_mode: "busy" as const,
  color: "#d79572",
  tags: ["Homeschool"],
  participant_member_ids: ["child:2"],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event" as const],
  school_link: {
    student_member_ids: ["child:2"],
    subject_ids: ["subject-1"],
    attendance_backrefs: [
      {
        child_id: "2",
        date: "2026-12-18",
        href: "/homeschool?attendance=2026-12-18&child=2&return=%2Fcalendar",
        can_view: true,
        can_edit: true,
      },
    ],
  },
  allowed_actions: ["view" as const, "update" as const, "export" as const],
};

const rangeResponse = {
  occurrences: [occurrence],
  source_summaries: [
    { layer: "events" as const, status: "complete" as const, count: 1 },
  ],
  coverage: {
    start: "2026-12-14",
    end: "2026-12-21",
    timezone: "Europe/Berlin",
    complete: true,
  },
  next_cursor: null,
};

function pendingRequest(
  id: string,
  title: string,
  allowedActions: CalendarRequest["allowed_actions"] = ["view", "decide"],
): CalendarRequest {
  return {
    id,
    version: 2,
    kind: "new_event",
    state: "pending",
    requester_member: {
      id: "child:2",
      display_name: "Sam",
      accent: "#d79572",
    },
    proposal: {
      title,
      time: {
        all_day: false,
        start: "2026-12-19T14:00",
        end: "2026-12-19T16:00",
        timezone: "Europe/Berlin",
      },
      requested_scope: "selected",
      suggested_member_ids: ["child:2"],
      duration_minutes: 120,
      needs_ride: true,
      recurrence: null,
      private_fields_present: false,
    },
    requester_note: "Could we go after lunch?",
    created_at: "2026-12-18T10:00:00Z",
    updated_at: "2026-12-18T10:00:00Z",
    expires_at: "2026-12-20T10:00:00Z",
    allowed_actions: allowedActions,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function RouteState() {
  const location = useLocation();
  return (
    <output aria-label="Current route">{`${location.pathname}${location.search}`}</output>
  );
}

function occurrenceNamed(
  eventId: string,
  title: string,
  start: string,
): CalendarOccurrence {
  return {
    ...occurrence,
    event_id: eventId,
    title,
    original_occurrence_key: start,
    original_start_local: start,
    display_start: start,
    display_end: `${start.slice(0, 11)}18:00`,
    display_start_date: start.slice(0, 10),
    display_end_date_exclusive: "2026-12-20",
  };
}

describe("Calendar page", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: true,
        },
        { key: "homeschool", name: "Homeschool", description: "" },
      ],
    });
    vi.spyOn(apiClient, "calendarMembers").mockResolvedValue(membersResponse);
    vi.spyOn(apiClient, "calendarRange").mockResolvedValue(rangeResponse);
    vi.spyOn(apiClient, "calendarLayers").mockResolvedValue({
      items: [],
      source_summaries: [],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "calendarViews").mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, "calendarRequests").mockResolvedValue({
      items: [],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "calendarReminderPreferences").mockResolvedValue({
      preferences: {
        version: 1,
        default_timed_rules: [],
        default_all_day_rules: [],
        categories: [],
        invitations: true,
        upcoming: true,
        request_decisions: true,
        changes: true,
        cancellations: true,
        conflict_alerts: true,
        morning_digest: false,
        weekly_digest: false,
        quiet_hours: {
          enabled: true,
          start: "21:00",
          end: "07:00",
          timezone: "Europe/Berlin",
        },
        channel_states: [
          { channel: "in_app", state: "enabled" },
          { channel: "browser_push", state: "permission_denied" },
        ],
      },
    });
    vi.spyOn(apiClient, "calendarDisplays").mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, "calendarAvailability").mockResolvedValue({
      conflicts: [],
      alternatives: [],
      checked_horizon: {
        start: "2026-12-18",
        end: "2026-12-20",
        complete: true,
        occurrence_count: 1,
      },
    });
    vi.spyOn(apiClient, "calendarEvent").mockResolvedValue({
      event: {
        id: "event-1",
        version: 3,
        created_by_member_id: "parent:1",
        organizer_member_id: "parent:1",
        scope: "selected",
        title: "Library club",
        tags: ["Homeschool"],
        status: "confirmed",
        busy_mode: "busy",
        time: {
          all_day: false,
          start: "2026-12-18T15:30",
          end: "2026-12-18T17:00",
          timezone: "Europe/Berlin",
        },
        recurrence: null,
        viewers: [],
        participants: [
          { member_id: "child:2", role: "required", response: "going" },
        ],
        guests: [],
        transport_legs: [],
        resource_reservations: [],
        reminder_rules: [],
        screen_publication: { mode: "hidden" },
        school_link: occurrence.school_link,
        source_links: [],
        deleted_at: null,
        recoverable_until: null,
        allowed_actions: ["view", "update", "export"],
      },
      occurrence,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts the initial range before sidebar loads and verifies both before enabling Add", async () => {
    const pendingRange =
      deferred<Awaited<ReturnType<typeof apiClient.calendarRange>>>();
    const pendingViews =
      deferred<Awaited<ReturnType<typeof apiClient.calendarViews>>>();
    vi.mocked(apiClient.calendarRange).mockReturnValue(pendingRange.promise);
    vi.mocked(apiClient.calendarViews).mockReturnValue(pendingViews.promise);

    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(apiClient.calendarRange).toHaveBeenCalledWith(
        expect.objectContaining({ timezone: "Europe/Berlin" }),
        expect.anything(),
      );
      expect(apiClient.calendarViews).toHaveBeenCalledTimes(1);
      expect(apiClient.calendarRequests).toHaveBeenCalledTimes(1);
      expect(apiClient.calendarReminderPreferences).toHaveBeenCalledTimes(1);
      expect(apiClient.calendarDisplays).toHaveBeenCalledTimes(1);
    });
    const rangeCall = vi.mocked(apiClient.calendarRange).mock
      .invocationCallOrder[0];
    for (const sidebarCall of [
      vi.mocked(apiClient.calendarViews).mock.invocationCallOrder[0],
      vi.mocked(apiClient.calendarRequests).mock.invocationCallOrder[0],
      vi.mocked(apiClient.calendarReminderPreferences).mock
        .invocationCallOrder[0],
      vi.mocked(apiClient.calendarDisplays).mock.invocationCallOrder[0],
    ]) {
      expect(rangeCall).toBeLessThan(sidebarCall);
    }
    expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull();

    await act(async () => {
      pendingRange.resolve(rangeResponse);
      await pendingRange.promise;
    });
    expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull();

    await act(async () => {
      pendingViews.resolve({ items: [] });
      await pendingViews.promise;
    });
    expect(
      await screen.findByRole("button", { name: /Add event/ }),
    ).toBeVisible();
  });

  it("keeps an account-change print refusal visible after clearing stale parent data", async () => {
    vi.spyOn(apiClient, "calendarExportConsent")
      .mockResolvedValueOnce({
        actor_member_id: "parent:1",
        can_manage: true,
        items: [],
      })
      .mockResolvedValue({
        actor_member_id: "parent:2",
        can_manage: true,
        items: [],
      });
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);

    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Library club")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Calendar settings" }));
    const settings = await screen.findByRole("dialog", {
      name: "Calendar settings",
    });
    const previewButton = within(settings).getByRole("button", {
      name: "Print current view",
    });
    await waitFor(() => expect(previewButton).toBeEnabled());
    fireEvent.click(previewButton);

    const preview = await screen.findByRole("dialog", {
      name: "Print preview",
    });
    expect(within(preview).getByText("Library club")).toBeVisible();
    fireEvent.click(
      within(preview).getByRole("button", { name: "Print / Save schedule" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      /^Could not print or save schedule:.*account changed.*reload/i,
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Print preview" })).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Calendar settings" }),
    ).toBeNull();
    expect(screen.queryByLabelText("Printable schedule")).toBeNull();
    expect(screen.queryByText("Library club")).toBeNull();
    expect(print).not.toHaveBeenCalled();
  });

  it("loads and follows Today in the authorized household timezone without minute polling", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-31T11:30:00Z"));
    localStorage.setItem(
      "family-manager.calendar.1",
      JSON.stringify({
        anchor: "2001-01-01",
        mode: "today",
        timeFormat: "24h",
        weekStart: "MO",
      }),
    );
    vi.mocked(apiClient.calendarMembers).mockResolvedValue({
      ...membersResponse,
      timezone: "Pacific/Kiritimati",
    });
    vi.mocked(apiClient.calendarRange).mockResolvedValue({
      ...rangeResponse,
      occurrences: [],
      coverage: {
        ...rangeResponse.coverage,
        start: "2027-01-01",
        end: "2027-01-02",
      },
    });

    render(
      <MemoryRouter initialEntries={["/calendar?view=today"]}>
        <App />
      </MemoryRouter>,
    );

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
    const callsAtLoad = vi.mocked(apiClient.calendarRange).mock.calls.length;
    expect(
      vi
        .mocked(apiClient.calendarRange)
        .mock.calls.every(([query]) => query.start === "2027-01-01"),
    ).toBe(true);
    expect(
      JSON.parse(localStorage.getItem("family-manager.calendar.1") ?? "{}"),
    ).toMatchObject({
      anchor: "2027-01-01",
      mode: "today",
      timeFormat: "24h",
      weekStart: "MO",
    });
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(apiClient.calendarRange).toHaveBeenCalledTimes(callsAtLoad);

    vi.setSystemTime(new Date("2027-01-01T11:30:00Z"));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2027-01-02", end: "2027-01-03" }),
        expect.anything(),
      ),
    );
  });

  it("keeps an explicit historical URL date when the household is already on another day", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-31T23:30:00Z"));
    render(
      <MemoryRouter
        initialEntries={[
          "/calendar?date=2026-12-18&view=today&return=%2Fhomeschool%3Fattendance%3D2026-12-18%26child%3D2%26mode%3Dview",
        ]}
      >
        <App />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2026-12-18", end: "2026-12-19" }),
        expect.anything(),
      ),
    );
    expect(
      screen.getByRole("link", { name: "Return to attendance" }),
    ).toHaveAttribute(
      "href",
      "/homeschool?attendance=2026-12-18&child=2&mode=view",
    );
  });

  it("moves the authorized attendance return into the open event dialog and restores it to the header after close", async () => {
    const loaded = await apiClient.calendarEvent("event-1");
    const actionableOccurrence: CalendarOccurrence = {
      ...occurrence,
      allowed_actions: ["view", "update", "duplicate"],
    };
    vi.mocked(apiClient.calendarRange).mockResolvedValue({
      ...rangeResponse,
      occurrences: [actionableOccurrence],
    });
    vi.mocked(apiClient.calendarEvent).mockResolvedValue({
      ...loaded,
      event: {
        ...loaded.event,
        allowed_actions: ["view", "update", "duplicate"],
      },
      occurrence: actionableOccurrence,
    });
    const returnTarget = "/homeschool?attendance=2026-12-18&child=2&mode=view";
    const route = `/calendar?date=2026-12-18&view=week&event=event-1&occurrence=2026-12-18T15%3A30&return=${encodeURIComponent(returnTarget)}`;
    render(
      <MemoryRouter initialEntries={[route]}>
        <App />
        <RouteState />
      </MemoryRouter>,
    );

    const detail = await screen.findByRole("dialog", { name: "Library club" });
    const returnLinks = screen.getAllByRole("link", {
      name: "Return to attendance",
    });
    expect(returnLinks).toHaveLength(1);
    expect(returnLinks[0]).toBe(
      within(detail).getByRole("link", {
        name: "Return to attendance",
      }),
    );
    expect(returnLinks[0]).toHaveAttribute("href", returnTarget);
    expect(
      within(detail).getByRole("link", { name: "Record attendance" }),
    ).toBeVisible();
    expect(within(detail).getByRole("button", { name: "Edit" })).toBeVisible();
    expect(
      within(detail).getByRole("button", { name: "Duplicate" }),
    ).toBeVisible();

    fireEvent.click(
      within(detail).getByRole("button", { name: "Close Library club" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Library club" })).toBeNull(),
    );
    const headerReturn = screen.getByRole("link", {
      name: "Return to attendance",
    });
    expect(headerReturn.closest("header")).not.toBeNull();
    fireEvent.click(headerReturn);
    expect(screen.getByLabelText("Current route")).toHaveTextContent(
      returnTarget,
    );
  });

  it("keeps an authorized view-only attendance return and View attendance action", async () => {
    const loaded = await apiClient.calendarEvent("event-1");
    const viewOnlyOccurrence = {
      ...occurrence,
      school_link: {
        ...occurrence.school_link,
        attendance_backrefs: occurrence.school_link.attendance_backrefs.map(
          (backref) => ({ ...backref, can_edit: false }),
        ),
      },
    };
    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: false,
        },
        { key: "homeschool", name: "Homeschool", description: "" },
      ],
    });
    vi.mocked(apiClient.calendarRange).mockResolvedValue({
      ...rangeResponse,
      occurrences: [viewOnlyOccurrence],
    });
    vi.mocked(apiClient.calendarEvent).mockResolvedValue({
      ...loaded,
      event: { ...loaded.event, school_link: viewOnlyOccurrence.school_link },
      occurrence: viewOnlyOccurrence,
    });
    const returnTarget = "/homeschool?attendance=2026-12-18&child=2&mode=view";
    render(
      <MemoryRouter
        initialEntries={[
          `/calendar?event=event-1&occurrence=2026-12-18T15%3A30&return=${encodeURIComponent(returnTarget)}`,
        ]}
      >
        <App />
      </MemoryRouter>,
    );

    const detail = await screen.findByRole("dialog", { name: "Library club" });
    expect(
      within(detail).getByRole("link", {
        name: "Return to attendance",
      }),
    ).toHaveAttribute("href", returnTarget);
    expect(
      within(detail).getByRole("link", { name: "View attendance" }),
    ).toBeVisible();
    expect(within(detail).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it.each([
    {
      name: "a redirect-like query",
      returnTarget:
        "/homeschool?attendance=2026-12-18&child=2&mode=view&next=https%3A%2F%2Fattacker.example",
      source: "allowed",
      modules: "allowed",
      childId: null,
    },
    {
      name: "an unrelated lookalike path",
      returnTarget:
        "/homeschool-archive?attendance=2026-12-18&child=2&mode=view",
      source: "allowed",
      modules: "allowed",
      childId: null,
    },
    {
      name: "a foreign URL",
      returnTarget:
        "https://attacker.example/homeschool?attendance=2026-12-18&child=2&mode=view",
      source: "allowed",
      modules: "allowed",
      childId: null,
    },
    {
      name: "a malformed attendance date",
      returnTarget: "/homeschool?attendance=2026-02-31&child=2&mode=view",
      source: "allowed",
      modules: "allowed",
      childId: null,
    },
    {
      name: "a missing view mode",
      returnTarget: "/homeschool?attendance=2026-12-18&child=2",
      source: "allowed",
      modules: "allowed",
      childId: null,
    },
    {
      name: "a source-specific denied backlink",
      returnTarget: "/homeschool?attendance=2026-12-18&child=2&mode=view",
      source: "denied",
      modules: "allowed",
      childId: null,
    },
    {
      name: "missing source backlink context",
      returnTarget: "/homeschool?attendance=2026-12-18&child=2&mode=view",
      source: "missing",
      modules: "allowed",
      childId: null,
    },
    {
      name: "missing Homeschool module access",
      returnTarget: "/homeschool?attendance=2026-12-18&child=2&mode=view",
      source: "allowed",
      modules: "missing",
      childId: null,
    },
    {
      name: "a child targeting another child's attendance",
      returnTarget: "/homeschool?attendance=2026-12-18&child=2&mode=view",
      source: "allowed",
      modules: "allowed",
      childId: 3,
    },
  ])(
    "does not expose Return to attendance for $name in the header or dialog",
    async ({ returnTarget, source, modules, childId }) => {
      const loaded = await apiClient.calendarEvent("event-1");
      const schoolLink =
        source === "missing"
          ? undefined
          : {
              ...occurrence.school_link,
              attendance_backrefs:
                occurrence.school_link.attendance_backrefs.map((backref) => ({
                  ...backref,
                  can_view: source !== "denied",
                })),
            };
      const guardedOccurrence = { ...occurrence, school_link: schoolLink };
      vi.mocked(apiClient.calendarRange).mockResolvedValue({
        ...rangeResponse,
        occurrences: [guardedOccurrence],
      });
      vi.mocked(apiClient.calendarEvent).mockResolvedValue({
        ...loaded,
        event: { ...loaded.event, school_link: schoolLink },
        occurrence: guardedOccurrence,
      });
      if (modules === "missing") {
        vi.mocked(apiClient.getMyModules).mockResolvedValue({
          modules: [
            {
              key: "calendar",
              name: "Calendar",
              description: "",
              can_manage: true,
            },
          ],
        });
      }
      if (childId !== null) {
        vi.mocked(apiClient.getCurrentSession).mockResolvedValue({
          user: {
            id: childId,
            household_id: 1,
            email: "child@example.test",
            role: "CHILD",
            is_household_owner: false,
            child_id: childId,
          },
          csrf_token: null,
        });
      }
      const route = `/calendar?date=2026-12-18&view=week&event=event-1&occurrence=2026-12-18T15%3A30&return=${encodeURIComponent(returnTarget)}`;
      render(
        <MemoryRouter initialEntries={[route]}>
          <App />
        </MemoryRouter>,
      );

      const detail = await screen.findByRole("dialog", {
        name: "Library club",
      });
      expect(
        within(detail).queryByRole("link", {
          name: "Return to attendance",
        }),
      ).toBeNull();
      expect(
        screen.queryByRole("link", {
          name: "Return to attendance",
        }),
      ).toBeNull();
    },
  );

  it("keeps an explicit future URL date instead of snapping it to household Today", async () => {
    render(
      <MemoryRouter initialEntries={["/calendar?date=2030-07-04&view=today"]}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2030-07-04", end: "2030-07-05" }),
        expect.anything(),
      ),
    );
  });

  it("keeps a Month-to-day drill date deliberate across a household wake", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2027-01-01T10:00:00Z"));
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=month"]}>
        <App />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("gridcell", {
        name: /Saturday, December 19/,
      }),
    );
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2026-12-19", end: "2026-12-20" }),
        expect.anything(),
      ),
    );
    const callsAfterDrill = vi.mocked(apiClient.calendarRange).mock.calls
      .length;
    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => Promise.resolve());

    expect(apiClient.calendarRange).toHaveBeenCalledTimes(callsAfterDrill);
    expect(
      screen.getByRole("heading", { name: "Saturday, December 19" }),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2027-01-02", end: "2027-01-03" }),
        expect.anything(),
      ),
    );
    vi.setSystemTime(new Date("2027-01-03T10:00:00Z"));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2027-01-03", end: "2027-01-04" }),
        expect.anything(),
      ),
    );
  });

  it("loads a real week, filters people and exposes the attendance round trip", async () => {
    vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=week"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "This week" }),
    ).toBeVisible();
    const libraryClub = await screen.findByRole("button", {
      name: /Library club/,
    });
    expect(libraryClub).toBeVisible();
    expect(libraryClub).toHaveStyle("--calendar-event-color: #d79572");
    expect(screen.getByRole("button", { name: "Show Sam" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: /Library club/ }));
    const detail = await screen.findByRole("dialog", { name: "Library club" });
    expect(
      within(detail).getByRole("link", { name: "Record attendance" }),
    ).toHaveAttribute(
      "href",
      "/homeschool?attendance=2026-12-18&child=2&return=%2Fcalendar%3Fdate%3D2026-12-18%26view%3Dweek%26event%3Devent-1%26occurrence%3D2026-12-18T15%253A30",
    );

    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: "2026-12-20", end: "2026-12-27" }),
        expect.anything(),
      ),
    );
  });

  it("switches views and optional layers without losing active people", async () => {
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=week"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "Show Sam" });

    fireEvent.click(screen.getByRole("button", { name: "Show Sam" }));
    fireEvent.click(screen.getByRole("button", { name: "Include Attendance" }));
    fireEvent.click(screen.getByRole("button", { name: "Month view" }));

    await waitFor(() => {
      const lastQuery = vi
        .mocked(apiClient.calendarRange)
        .mock.calls.at(-1)?.[0];
      expect(lastQuery?.filter.member_ids).toEqual(["child:2"]);
      expect(lastQuery?.filter.layers).toEqual(["events", "attendance"]);
      expect(lastQuery?.start).toBe("2026-11-29");
      expect(lastQuery?.end).toBe("2027-01-10");
    });
    expect(screen.getByRole("grid", { name: "December 2026" })).toBeVisible();
  });

  it("searches authorized plans and keeps no-match copy distinct", async () => {
    vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
    vi.mocked(apiClient.calendarRange).mockResolvedValue({
      ...rangeResponse,
      occurrences: [{ ...occurrence, color: undefined }],
    });
    vi.spyOn(apiClient, "calendarSearch").mockResolvedValue({
      items: [],
      next_cursor: null,
    });
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("heading", { name: "This week" });
    expect(
      await screen.findByRole("button", { name: /Library club/ }),
    ).toHaveStyle("--calendar-event-color: var(--accent-cyan)");
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search calendar" }),
      {
        target: { value: "museum" },
      },
    );
    fireEvent.submit(screen.getByRole("search"));
    expect(await screen.findByText("Nothing matches “museum”.")).toBeVisible();
    expect(apiClient.calendarSearch).toHaveBeenCalledWith(
      expect.objectContaining({ q: "museum", timezone: "Europe/Berlin" }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("publishes the reviewed edits when a parent edits and approves a request", async () => {
    const request = pendingRequest("request-1", "Pool afternoon");
    vi.mocked(apiClient.calendarRequests).mockResolvedValue({
      items: [request],
      next_cursor: null,
    });
    const decide = vi
      .spyOn(apiClient, "calendarRequestDecision")
      .mockResolvedValue({} as never);

    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Pool afternoon" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pool afternoon",
    });
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: "Pool and pizza" },
    });
    fireEvent.change(within(dialog).getByLabelText("Decision note"), {
      target: { value: "Meet at the front desk." },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Edit & approve" }),
    );

    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(
        "request-1",
        expect.objectContaining({
          expected_version: 2,
          decision: "edit_and_approve",
          decision_note: "Meet at the front desk.",
          published_event: expect.objectContaining({
            title: "Pool and pizza",
            participants: [{ member_id: "child:2", role: "required" }],
          }),
        }),
      ),
    );
  });

  it.each([
    ["view-only parent", "PARENT" as const, "Add event"],
    ["view-only child", "CHILD" as const, "Add my plan"],
  ])(
    "keeps a %s read-only even when the roster says they can schedule",
    async (_label, role, addLabel) => {
      vi.mocked(apiClient.getCurrentSession).mockResolvedValue({
        user: {
          id: role === "CHILD" ? 2 : 1,
          household_id: 1,
          email: `${role.toLowerCase()}@example.test`,
          role,
          is_household_owner: false,
          child_id: role === "CHILD" ? 2 : null,
        },
        csrf_token: null,
      });
      vi.mocked(apiClient.getMyModules).mockResolvedValue({
        modules: [
          {
            key: "calendar",
            name: "Calendar",
            description: "",
            can_manage: false,
          },
        ],
      });
      vi.mocked(apiClient.calendarMembers).mockResolvedValue({
        ...membersResponse,
        members: membersResponse.members.map((member) => ({
          ...member,
          is_self:
            role === "CHILD"
              ? member.id === "child:2"
              : member.id === "parent:1",
          can_schedule: true,
        })),
      });

      render(
        <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
          <App />
        </MemoryRouter>,
      );

      expect(
        await screen.findByText(
          "View-only calendar. Management controls are hidden.",
        ),
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: addLabel })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Library club/ }));
      const detail = await screen.findByRole("dialog", {
        name: "Library club",
      });
      expect(within(detail).queryByRole("button", { name: "Edit" })).toBeNull();
      fireEvent.click(
        within(detail).getByRole("button", { name: "Close Library club" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Calendar settings" }),
      );
      const settings = await screen.findByRole("dialog", {
        name: "Calendar settings",
      });
      expect(
        within(settings).getByRole("button", {
          name: "Save reminder settings",
        }),
      ).toBeVisible();
      expect(within(settings).queryByText(/Save current/)).toBeNull();
      expect(within(settings).queryByText("Choose .ics file")).toBeNull();
      expect(
        within(settings).queryByRole("button", { name: "Export .ics" }),
      ).toBeNull();
    },
  );

  it("removes stale management actions after the grant is revoked", async () => {
    const request = pendingRequest("request-revoked", "Pool afternoon");
    vi.mocked(apiClient.calendarRequests).mockResolvedValue({
      items: [request],
      next_cursor: null,
    });
    vi.mocked(apiClient.getMyModules)
      .mockResolvedValueOnce({
        modules: [
          {
            key: "calendar",
            name: "Calendar",
            description: "",
            can_manage: true,
          },
        ],
      })
      .mockResolvedValue({
        modules: [
          {
            key: "calendar",
            name: "Calendar",
            description: "",
            can_manage: false,
          },
        ],
      });
    vi.spyOn(apiClient, "calendarRequestDecision").mockRejectedValue(
      new ApiClientError(403, "Calendar grant revoked.", {
        error: { code: "forbidden", message: "Calendar grant revoked." },
      }),
    );
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("button", { name: /Add event/ }),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Pool afternoon" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pool afternoon",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull(),
    );
    expect(
      screen.getByText("View-only calendar. Management controls are hidden."),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Pool afternoon" }),
      ).toBeNull(),
    );
  });

  it("blocks a partially removed saved people filter until an explicit reset", async () => {
    vi.spyOn(apiClient, "calendarSearch").mockResolvedValue({
      items: [
        occurrenceNamed("search-result", "Search result", "2026-12-18T12:00"),
      ],
      next_cursor: null,
    });
    vi.mocked(apiClient.calendarViews).mockResolvedValue({
      items: [
        {
          id: "view-removed-member",
          version: 1,
          name: "Jo only",
          mode: "week",
          timezone: "Europe/Berlin",
          week_start: "SU",
          time_format: "12h",
          filter: {
            member_ids: ["child:2", "child:removed"],
            member_match: "together",
            include_visible_to: false,
            layers: ["events"],
            scopes: [],
            tags: [],
            statuses: [],
            busy_modes: [],
            homeschool_only: false,
            show_completed_chores: false,
          },
        },
      ],
    });
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    const savedView = await screen.findByRole("button", {
      name: /^Jo only/,
    });
    await screen.findByRole("button", { name: /Library club/ });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search calendar" }),
      {
        target: { value: "result" },
      },
    );
    fireEvent.submit(screen.getByRole("search"));
    expect(
      await screen.findByRole("button", {
        name: /Open Search result, 12:00 pm · continues/,
      }),
    ).toBeVisible();
    const unfilteredCallsBefore = vi
      .mocked(apiClient.calendarRange)
      .mock.calls.filter(
        ([query]) => query.filter.member_ids.length === 0,
      ).length;
    fireEvent.click(savedView);
    expect(screen.queryByRole("button", { name: /Search result/ })).toBeNull();
    expect(
      await screen.findByText(
        "A selected person is no longer available. Choose another person before loading plans.",
      ),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        vi
          .mocked(apiClient.calendarRange)
          .mock.calls.filter(([query]) => query.filter.member_ids.length === 0)
          .length,
      ).toBe(unfilteredCallsBefore),
    );
    expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Include Attendance" }));
    expect(
      vi
        .mocked(apiClient.calendarRange)
        .mock.calls.filter(([query]) =>
          query.filter.member_ids.includes("child:removed"),
        ),
    ).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Show everyone" }));
    expect(
      await screen.findByRole("button", { name: /Add event/ }),
    ).toBeVisible();
  });

  it("keeps the last verified range read-only across a transient failure and recovers", async () => {
    vi.mocked(apiClient.calendarRange)
      .mockResolvedValueOnce(rangeResponse)
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValue(rangeResponse);
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=week"]}>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("button", { name: /Library club/ }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Include Attendance" }));
    expect(
      await screen.findByText(
        "Showing the last verified calendar. Management actions are unavailable until refresh succeeds.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /Library club/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull();
    const moduleCalls = vi.mocked(apiClient.getMyModules).mock.calls.length;
    const memberCalls = vi.mocked(apiClient.calendarMembers).mock.calls.length;
    const requestCalls = vi.mocked(apiClient.calendarRequests).mock.calls
      .length;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("button", { name: /Add event/ }),
    ).toBeVisible();
    expect(vi.mocked(apiClient.getMyModules).mock.calls.length).toBeGreaterThan(
      moduleCalls,
    );
    expect(
      vi.mocked(apiClient.calendarMembers).mock.calls.length,
    ).toBeGreaterThan(memberCalls);
    expect(
      vi.mocked(apiClient.calendarRequests).mock.calls.length,
    ).toBeGreaterThan(requestCalls);
  });

  it("keeps a real unsaved editor draft mounted and locked through same-session refresh failure", async () => {
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=week"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: /Library club/ });
    fireEvent.click(screen.getByRole("button", { name: /Add event/ }));
    const editor = await screen.findByRole("dialog", { name: "Add an event" });
    fireEvent.change(within(editor).getByLabelText("Title"), {
      target: { value: "Keep this refresh draft" },
    });
    fireEvent.change(within(editor).getByLabelText("Description"), {
      target: { value: "Private in-memory working notes" },
    });

    const grants =
      deferred<Awaited<ReturnType<typeof apiClient.getMyModules>>>();
    vi.mocked(apiClient.getMyModules).mockReturnValue(grants.promise);
    vi.mocked(apiClient.calendarRange).mockRejectedValueOnce(
      new Error("range temporarily unavailable"),
    );
    const grantCalls = vi.mocked(apiClient.getMyModules).mock.calls.length;
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(
        vi.mocked(apiClient.getMyModules).mock.calls.length,
      ).toBeGreaterThan(grantCalls),
    );

    expect(screen.getByRole("dialog", { name: "Add an event" })).toBeVisible();
    expect(screen.getByLabelText("Title")).toHaveValue(
      "Keep this refresh draft",
    );
    expect(screen.getByLabelText("Description")).toHaveValue(
      "Private in-memory working notes",
    );
    expect(screen.getByRole("button", { name: "Create event" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close editor" })).toBeEnabled();

    await act(async () => {
      grants.resolve({
        modules: [
          {
            key: "calendar",
            name: "Calendar",
            description: "",
            can_manage: true,
          },
          { key: "homeschool", name: "Homeschool", description: "" },
        ],
      });
      await grants.promise;
    });
    expect(
      await screen.findByText(
        "Showing the last verified calendar. Management actions are unavailable until refresh succeeds.",
      ),
    ).toBeVisible();
    expect(screen.getByLabelText("Title")).toHaveValue(
      "Keep this refresh draft",
    );
    expect(screen.getByRole("button", { name: "Create event" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Create event" }),
      ).toBeEnabled(),
    );
    expect(screen.getByLabelText("Title")).toHaveValue(
      "Keep this refresh draft",
    );
    expect(screen.getByLabelText("Description")).toHaveValue(
      "Private in-memory working notes",
    );
  }, 10_000);

  it("clears a protected draft and rejects an older shell result after grant loss", async () => {
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=week"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: /Library club/ });
    fireEvent.click(screen.getByRole("button", { name: /Add event/ }));
    const editor = await screen.findByRole("dialog", { name: "Add an event" });
    fireEvent.change(within(editor).getByLabelText("Title"), {
      target: { value: "Must be cleared" },
    });
    await waitFor(() => expect(apiClient.getMyModules).toHaveBeenCalled());

    const lateMembers =
      deferred<Awaited<ReturnType<typeof apiClient.calendarMembers>>>();
    vi.mocked(apiClient.calendarMembers).mockReturnValueOnce(
      lateMembers.promise,
    );
    const memberCalls = vi.mocked(apiClient.calendarMembers).mock.calls.length;
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(
        vi.mocked(apiClient.calendarMembers).mock.calls.length,
      ).toBeGreaterThan(memberCalls),
    );
    const requestCalls = vi.mocked(apiClient.calendarRequests).mock.calls
      .length;
    vi.mocked(apiClient.getMyModules).mockResolvedValue({ modules: [] });
    window.dispatchEvent(new Event("online"));

    await waitFor(() =>
      expect(screen.queryByDisplayValue("Must be cleared")).toBeNull(),
    );
    await act(async () => {
      lateMembers.resolve(membersResponse);
      await lateMembers.promise;
    });
    expect(screen.queryByDisplayValue("Must be cleared")).toBeNull();
    expect(apiClient.calendarRequests).toHaveBeenCalledTimes(requestCalls);
  });

  it("rejects an older pending-plan response after a newer grant loss", async () => {
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=week"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: /Library club/ });
    const lateRequests =
      deferred<Awaited<ReturnType<typeof apiClient.calendarRequests>>>();
    vi.mocked(apiClient.calendarRequests).mockReturnValueOnce(
      lateRequests.promise,
    );
    const requestCalls = vi.mocked(apiClient.calendarRequests).mock.calls
      .length;
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(
        vi.mocked(apiClient.calendarRequests).mock.calls.length,
      ).toBeGreaterThan(requestCalls),
    );

    vi.mocked(apiClient.getMyModules).mockResolvedValue({ modules: [] });
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull(),
    );
    await act(async () => {
      lateRequests.resolve({
        items: [pendingRequest("late-request", "Late private plan")],
        next_cursor: null,
      });
      await lateRequests.promise;
    });

    expect(screen.queryByText("Late private plan")).toBeNull();
  });

  it("replays the exact acknowledged create after an uncertain response", async () => {
    const reviewed = {
      conflicts: [
        {
          subject_kind: "member" as const,
          subject_id: "child:2",
          start: "2026-12-18T14:00",
          end: "2026-12-18T15:00",
          timezone: "Europe/Berlin",
          severity: "blocking" as const,
          reason: "busy" as const,
          label: "Sam is busy",
        },
      ],
      alternatives: [],
      checked_horizon: {
        start: "2026-12-18",
        end: "2026-12-19",
        complete: true,
        occurrence_count: 1,
      },
      conflict_acknowledgement_token: "reviewed-token",
    };
    vi.mocked(apiClient.calendarAvailability).mockResolvedValue(reviewed);
    const savedEvent = (await apiClient.calendarEvent("event-1")).event;
    const create = vi
      .spyOn(apiClient, "calendarCreate")
      .mockRejectedValueOnce(new Error("network dropped after commit"))
      .mockResolvedValue({
        result: { event: savedEvent, occurrence },
        operation_id: "server-create",
        replayed: true,
        affected_dates: ["2026-12-18"],
      });
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18&view=week"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: /Library club/ });
    fireEvent.click(screen.getByRole("button", { name: /Add event/ }));
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Conflict retry" },
    });
    await screen.findByText("Sam is busy");
    fireEvent.click(screen.getByText("Find a time, transport, and resources"));
    fireEvent.click(
      screen.getByText(
        "I reviewed these conflicts and still want to use this time.",
      ),
    );
    const preview = deferred<typeof reviewed>();
    vi.mocked(apiClient.calendarAvailability).mockReturnValueOnce(
      preview.promise,
    );
    const availabilityCalls = vi.mocked(apiClient.calendarAvailability).mock
      .calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() =>
      expect(apiClient.calendarAvailability).toHaveBeenCalledTimes(
        availabilityCalls + 1,
      ),
    );
    await act(async () => {
      preview.resolve({
        ...reviewed,
        conflict_acknowledgement_token: "rotated-later-token",
      });
      await preview.promise;
    });
    expect(
      await screen.findByText(/network dropped after commit/),
    ).toBeVisible();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: "reviewed-token",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(apiClient.calendarAvailability).toHaveBeenCalledTimes(
      availabilityCalls + 1,
    );
    expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0]);
  });

  it("gives a child with the real Calendar management grant the native-style personal/request flow", async () => {
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue({
      user: {
        id: 2,
        household_id: 1,
        email: "sam@example.test",
        role: "CHILD",
        is_household_owner: false,
        child_id: 2,
      },
      csrf_token: null,
    });
    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: true,
        },
      ],
    });
    vi.mocked(apiClient.calendarMembers).mockResolvedValue({
      ...membersResponse,
      default_member_id: "child:2",
      members: membersResponse.members.map((member) => ({
        ...member,
        is_self: member.id === "child:2",
      })),
    });

    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Add my plan/ }));
    const editor = await screen.findByRole("dialog", { name: "Add an event" });
    expect(
      within(editor).getByRole("button", { name: "Save for me" }),
    ).toBeVisible();
    expect(
      within(editor).getByRole("button", { name: "Ask to share" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Display controls" }),
    ).toBeNull();
  });

  it("reuses both operation ids when retrying the two-stage child share flow", async () => {
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue({
      user: {
        id: 2,
        household_id: 1,
        email: "sam@example.test",
        role: "CHILD",
        is_household_owner: false,
        child_id: 2,
      },
      csrf_token: null,
    });
    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: true,
        },
      ],
    });
    vi.mocked(apiClient.calendarMembers).mockResolvedValue({
      ...membersResponse,
      default_member_id: "child:2",
      members: membersResponse.members.map((member) => ({
        ...member,
        is_self: member.id === "child:2",
      })),
    });
    const baseEvent = (await apiClient.calendarEvent("event-1")).event;
    const personalEvent = {
      ...baseEvent,
      id: "personal-event",
      version: 1,
      created_by_member_id: "child:2",
      organizer_member_id: "child:2",
      scope: "personal" as const,
      title: "My pool plan",
      viewers: [],
      participants: [
        {
          member_id: "child:2",
          role: "required" as const,
          response: "going" as const,
        },
      ],
    };
    const create = vi.spyOn(apiClient, "calendarCreate").mockResolvedValue({
      result: { event: personalEvent, occurrence },
      operation_id: "server-personal",
      replayed: false,
      affected_dates: ["2026-12-18"],
    });
    const createRequest = vi
      .spyOn(apiClient, "calendarRequestCreate")
      .mockRejectedValueOnce(new Error("network dropped after request"))
      .mockResolvedValueOnce({
        result: pendingRequest("request-share", "My pool plan", [
          "view",
          "revise",
          "withdraw",
        ]),
        operation_id: "server-share",
        replayed: true,
        affected_dates: ["2026-12-18"],
      });
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Add my plan/ }));
    const editor = await screen.findByRole("dialog", { name: "Add an event" });
    fireEvent.change(within(editor).getByLabelText("Title"), {
      target: { value: "My pool plan" },
    });
    fireEvent.click(
      within(editor).getByRole("button", { name: "Ask to share" }),
    );
    expect(await within(editor).findByText(/network dropped/)).toBeVisible();
    fireEvent.click(
      within(editor).getByRole("button", { name: "Ask to share" }),
    );
    await waitFor(() => expect(createRequest).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].operation_id).toBe(
      create.mock.calls[1][0].operation_id,
    );
    expect(createRequest.mock.calls[0][0].operation_id).toBe(
      createRequest.mock.calls[1][0].operation_id,
    );
    expect(createRequest.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        kind: "promote_event",
        source_event_id: "personal-event",
        source_event_version: 1,
      }),
    );
  });

  it("loads every range and request page while de-duplicating cursor overlap", async () => {
    const music = occurrenceNamed(
      "event-2",
      "Music lesson",
      "2026-12-19T17:00",
    );
    vi.mocked(apiClient.calendarRange).mockImplementation(async (query) =>
      query?.cursor
        ? {
            ...rangeResponse,
            occurrences: [occurrence, music],
            next_cursor: null,
          }
        : {
            ...rangeResponse,
            coverage: { ...rangeResponse.coverage, complete: false },
            next_cursor: "range-next",
          },
    );
    vi.mocked(apiClient.calendarRequests).mockImplementation(async (query) =>
      query?.cursor
        ? {
            items: [pendingRequest("request-2", "Skating")],
            next_cursor: null,
          }
        : {
            items: [pendingRequest("request-1", "Pool afternoon")],
            next_cursor: "requests-next",
          },
    );

    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("button", { name: /Music lesson/ }),
    ).toBeVisible();
    expect(
      await screen.findByRole("button", { name: "Skating" }),
    ).toBeVisible();
    expect(
      vi
        .mocked(apiClient.calendarRange)
        .mock.calls.some(([query]) => query.cursor === "range-next"),
    ).toBe(true);
    expect(
      vi
        .mocked(apiClient.calendarRequests)
        .mock.calls.some(([query]) => query?.cursor === "requests-next"),
    ).toBe(true);
    expect(
      screen.getAllByRole("button", { name: /Library club/ }),
    ).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Add event/ })).toBeVisible();
  });

  it("keeps terminally incomplete multipage coverage read-only", async () => {
    vi.mocked(apiClient.calendarRange).mockImplementation(async (query) => ({
      ...rangeResponse,
      coverage: { ...rangeResponse.coverage, complete: false },
      next_cursor: query.cursor ? null : "range-next",
    }));
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("button", { name: /Library club/ }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull();
  });

  it("clears protected state when a later range page is denied", async () => {
    vi.mocked(apiClient.calendarRange)
      .mockResolvedValueOnce(rangeResponse)
      .mockResolvedValueOnce({
        ...rangeResponse,
        coverage: { ...rangeResponse.coverage, complete: false },
        next_cursor: "later",
      })
      .mockRejectedValueOnce(
        new ApiClientError(403, "Forbidden", {
          error: { code: "forbidden", message: "Forbidden" },
        }),
      );
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("button", { name: /Library club/ }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Include Attendance" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Forbidden/);
    expect(screen.queryByRole("button", { name: /Library club/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add event/ })).toBeNull();
  });

  it("loads independent layer cursor pages", async () => {
    vi.mocked(apiClient.calendarLayers).mockImplementation(async (query) => ({
      items: [
        {
          id: query.cursor ? "attendance-2" : "attendance-1",
          layer: "attendance",
          date: query.cursor ? "2026-12-19" : "2026-12-18",
          end_date_exclusive: query.cursor ? "2026-12-20" : "2026-12-19",
          title: query.cursor ? "Science attendance" : "Math attendance",
          member_ids: ["child:2"],
          status: "recorded",
          informational: true,
        },
      ],
      source_summaries: [{ layer: "attendance", status: "complete", count: 2 }],
      next_cursor: query.cursor ? null : "layers-next",
    }));
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Show Sam" }));
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    const filters = await screen.findByRole("dialog", {
      name: "Calendar filters",
    });
    fireEvent.click(within(filters).getByRole("radio", { name: /Together/ }));
    fireEvent.click(within(filters).getByRole("button", { name: "Done" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Include Attendance" }),
    );
    expect(await screen.findByText("Science attendance")).toBeVisible();
    expect(
      vi
        .mocked(apiClient.calendarLayers)
        .mock.calls.some(([query]) => query.cursor === "layers-next"),
    ).toBe(true);
    expect(
      vi
        .mocked(apiClient.calendarLayers)
        .mock.calls.every(
          ([query]) =>
            query.member_match === "together" &&
            query.member_ids?.includes("child:2") === true,
        ),
    ).toBe(true);
  });

  it("loads all search pages and ignores a late result after the query changes", async () => {
    let resolveMuseum!: (value: {
      items: CalendarOccurrence[];
      next_cursor: null;
    }) => void;
    const museumPromise = new Promise<{
      items: CalendarOccurrence[];
      next_cursor: null;
    }>((resolve) => {
      resolveMuseum = resolve;
    });
    const park = occurrenceNamed(
      "event-park",
      "Park picnic",
      "2026-12-19T12:00",
    );
    const parkWalk = occurrenceNamed(
      "event-park-walk",
      "Park walk",
      "2026-12-19T15:00",
    );
    vi.spyOn(apiClient, "calendarSearch").mockImplementation((query) => {
      if (query.q === "museum") return museumPromise;
      return Promise.resolve(
        query.cursor
          ? { items: [park, parkWalk], next_cursor: null }
          : { items: [park], next_cursor: "search-next" },
      );
    });
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    const searchbox = await screen.findByRole("searchbox", {
      name: "Search calendar",
    });
    fireEvent.change(searchbox, { target: { value: "museum" } });
    fireEvent.submit(screen.getByRole("search"));
    fireEvent.change(searchbox, { target: { value: "park" } });
    await waitFor(() => expect(searchbox).toHaveValue("park"));
    fireEvent.submit(screen.getByRole("search"));
    expect(
      await screen.findByRole("button", { name: /Park picnic/ }),
    ).toBeVisible();
    expect(
      await screen.findByRole("button", { name: /Park walk/ }),
    ).toBeVisible();
    expect(
      vi
        .mocked(apiClient.calendarSearch)
        .mock.calls.some(([query]) => query.cursor === "search-next"),
    ).toBe(true);
    await act(async () => {
      resolveMuseum({
        items: [
          occurrenceNamed("event-museum", "Museum visit", "2026-12-19T10:00"),
        ],
        next_cursor: null,
      });
    });
    expect(screen.queryByRole("button", { name: /Museum visit/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Park picnic/ })).toBeVisible();
  });

  it("requires a deliberate conflict acknowledgement and sends the exact preview token", async () => {
    const request = pendingRequest("request-conflict", "Pool afternoon");
    vi.mocked(apiClient.calendarRequests).mockResolvedValue({
      items: [request],
      next_cursor: null,
    });
    vi.mocked(apiClient.calendarAvailability).mockResolvedValue({
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child:2",
          start: "2026-12-19T13:45",
          end: "2026-12-19T14:15",
          timezone: "Europe/Berlin",
          severity: "blocking",
          reason: "travel",
          label: "Sam needs travel time",
        },
      ],
      alternatives: [
        {
          start: "2026-12-19T16:30",
          end: "2026-12-19T18:30",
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
      conflict_acknowledgement_token: "signed-current-conflict",
    });
    const decide = vi
      .spyOn(apiClient, "calendarRequestDecision")
      .mockResolvedValue({} as never);
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Pool afternoon" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pool afternoon",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(
      await within(dialog).findByText(/Sam needs travel time/),
    ).toBeVisible();
    expect(decide).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Acknowledge conflict and approve",
      }),
    );
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(
        "request-conflict",
        expect.objectContaining({
          conflict_acknowledgement_token: "signed-current-conflict",
        }),
      ),
    );
  });

  it("uses a fresh conflict challenge returned by the real decision response", async () => {
    const request = pendingRequest("request-server-conflict", "Room booking");
    vi.mocked(apiClient.calendarRequests).mockResolvedValue({
      items: [request],
      next_cursor: null,
    });
    const decide = vi
      .spyOn(apiClient, "calendarRequestDecision")
      .mockRejectedValueOnce(
        new ApiClientError(409, "Review the resource conflict.", {
          error: {
            code: "conflict_ack_required",
            message: "Review the resource conflict.",
            conflict_token: "server-current-token",
            conflicts: [
              {
                subject_kind: "resource",
                subject_id: "resource:car",
                start: "2026-12-19T14:00",
                end: "2026-12-19T16:00",
                timezone: "Europe/Berlin",
                severity: "blocking",
                reason: "resource_reserved",
                label: "Family car is reserved",
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce({} as never);
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Room booking" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Room booking" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(
      await within(dialog).findByText(/Family car is reserved/),
    ).toBeVisible();
    expect(decide).toHaveBeenCalledTimes(1);
    expect(
      decide.mock.calls[0][1].conflict_acknowledgement_token,
    ).toBeUndefined();
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Acknowledge conflict and approve",
      }),
    );
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(2));
    expect(decide.mock.calls[1][1].conflict_acknowledgement_token).toBe(
      "server-current-token",
    );
  });

  it("reloads a stale request version without discarding the parent's draft", async () => {
    const request = pendingRequest("request-stale", "Pool afternoon");
    const refreshed = { ...request, version: 3 };
    vi.mocked(apiClient.calendarRequests).mockResolvedValue({
      items: [request],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "calendarRequest").mockResolvedValue({
      request: refreshed,
    });
    const decide = vi
      .spyOn(apiClient, "calendarRequestDecision")
      .mockRejectedValueOnce(
        new ApiClientError(409, "Request changed.", {
          error: {
            code: "stale_version",
            message: "Request changed.",
            current_version: 3,
          },
        }),
      )
      .mockResolvedValueOnce({} as never);
    render(
      <MemoryRouter initialEntries={["/calendar?date=2026-12-18"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Pool afternoon" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pool afternoon",
    });
    const title = within(dialog).getByLabelText("Title");
    fireEvent.change(title, { target: { value: "Pool draft retained" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Edit & approve" }),
    );
    expect(
      await screen.findByText(/This request changed on the server/),
    ).toBeVisible();
    expect(title).toHaveValue("Pool draft retained");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Edit & approve" }),
    );
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(2));
    expect(decide.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        expected_version: 3,
        published_event: expect.objectContaining({
          title: "Pool draft retained",
        }),
      }),
    );
  });
});
