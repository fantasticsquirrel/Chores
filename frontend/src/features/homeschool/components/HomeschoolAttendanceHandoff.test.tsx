import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { CalendarOccurrence } from "@family-manager/family-api";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";

import { apiClient } from "../../../api";
import { useAuth } from "../../../auth/useAuth";
import { HomeschoolPage } from "../../../pages/HomeschoolPage";
import { addCalendarDays } from "../../calendar/lib/calendarDate";

vi.mock("../../../auth/useAuth", () => ({ useAuth: vi.fn() }));

const children = [
  { id: 1, household_id: 7, name: "Avery", active: true },
  { id: 2, household_id: 7, name: "Blake", active: true },
  { id: 3, household_id: 7, name: "Casey", active: false },
];

function auth(manageable = true, householdId = 7) {
  return {
    status: "authenticated" as const,
    user: {
      id: 70,
      household_id: householdId,
      email: "parent@example.test",
      role: "PARENT" as const,
      is_household_owner: false,
      child_id: null,
    },
    moduleKeys: ["homeschool"],
    manageableModuleKeys: manageable ? ["homeschool"] : [],
    setAuthenticatedSession: vi.fn(),
    refreshModuleAccess: vi.fn(),
    clearSession: vi.fn(),
    logout: vi.fn(),
  };
}

function arrange(manageable = true) {
  vi.mocked(useAuth).mockReturnValue(auth(manageable));
  vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
  vi.spyOn(apiClient, "listHomeschoolSubjects").mockResolvedValue([
    { id: 8, household_id: 7, name: "Science", color: "#1d4ed8", active: true },
  ]);
  vi.spyOn(apiClient, "listHomeschoolSemesters").mockResolvedValue([]);
  vi.spyOn(apiClient, "listHomeschoolAttendance").mockResolvedValue([]);
  vi.spyOn(apiClient, "listHomeschoolDayComments").mockResolvedValue([]);
  vi.spyOn(apiClient, "listHomeschoolGrades").mockResolvedValue([]);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function plannedOccurrence({
  childId,
  date,
  eventId,
}: {
  childId: number;
  date: string;
  eventId: string;
}): CalendarOccurrence {
  return {
    event_id: eventId,
    event_version: 1,
    original_occurrence_key: `${eventId}-occurrence`,
    original_start_local: `${date}T10:00`,
    display_start: `${date}T10:00`,
    display_end: `${date}T11:00`,
    display_start_date: date,
    display_end_date_exclusive: addCalendarDays(date, 1),
    timezone: "Europe/Berlin",
    all_day: false,
    title: `Plan ${eventId}`,
    scope: "selected",
    status: "confirmed",
    busy_mode: "busy",
    tags: [],
    participant_member_ids: [],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    school_link: {
      student_member_ids: [],
      subject_ids: [],
      attendance_backrefs: [
        {
          child_id: childId.toString(),
          date,
          href: `/homeschool?attendance=${date}&child=${childId}`,
          can_view: true,
          can_edit: false,
        },
      ],
    },
    allowed_actions: ["view"],
  };
}

function RouteState(): React.ReactElement {
  const location = useLocation();
  return (
    <output aria-label="Current route">{`${location.pathname}${location.search}`}</output>
  );
}

function NavigateAcrossYear(): React.ReactElement {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate("/homeschool?attendance=2027-01-02&child=2")}
    >
      Open January attendance
    </button>
  );
}

describe("Homeschool Calendar handoff", () => {
  afterEach(() => vi.restoreAllMocks());

  it("opens a distant date for child B and retains that focus after closing", async () => {
    arrange();
    vi.mocked(apiClient.listHomeschoolAttendance).mockResolvedValue([
      {
        id: 91,
        household_id: 7,
        child_id: 2,
        subject_id: 8,
        date: "2026-09-03",
        present: true,
        comment: "Historical record",
      },
    ]);
    vi.mocked(apiClient.listHomeschoolSemesters).mockResolvedValue([
      {
        id: 12,
        household_id: 7,
        name: "Fall",
        start_date: "2026-09-01",
        end_date: "2026-12-18",
        active: true,
      },
    ]);
    const save = vi.spyOn(apiClient, "upsertHomeschoolAttendance");
    const calendarRange = vi.spyOn(apiClient, "calendarRange");
    render(
      <MemoryRouter
        initialEntries={[
          "/homeschool?attendance=2027-01-02&child=2&return=%2Fcalendar%3Fdate%3D2027-01-02%26event%3Devent-b%26occurrence%3Dmoved-b",
        ]}
      >
        <HomeschoolPage />
        <RouteState />
      </MemoryRouter>,
    );

    const calendar = (
      await screen.findByRole("heading", {
        name: "Attendance Calendar",
      })
    ).closest("article")!;
    await waitFor(() =>
      expect(within(calendar).getByLabelText("Child")).toHaveValue("2"),
    );
    expect(
      within(calendar).getByRole("heading", { name: "January 2027" }),
    ).toBeVisible();
    expect(
      within(calendar).getByRole("button", {
        name: "2027-01-02, no attendance recorded",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/Blake · Saturday, January 2, 2027/),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Return to Calendar" }),
    ).toHaveAttribute(
      "href",
      "/calendar?date=2027-01-02&event=event-b&occurrence=moved-b",
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close attendance editor" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(within(calendar).getByLabelText("Child")).toHaveValue("2");
    expect(
      within(calendar).getByRole("heading", { name: "January 2027" }),
    ).toBeVisible();
    expect(
      within(calendar).getByRole("button", {
        name: "2027-01-02, no attendance recorded",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Current route")).toHaveTextContent(
      "/homeschool?attendance=2027-01-02&child=2&mode=view&return=%2Fcalendar%3Fdate%3D2027-01-02%26event%3Devent-b%26occurrence%3Dmoved-b",
    );
    expect(save).not.toHaveBeenCalled();
    expect(calendarRange).not.toHaveBeenCalled();
  });

  it("updates the focused month when the same household navigates across December and January", async () => {
    arrange();
    render(
      <MemoryRouter
        initialEntries={["/homeschool?attendance=2026-12-31&child=2"]}
      >
        <NavigateAcrossYear />
        <HomeschoolPage />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/Blake · Thursday, December 31, 2026/),
    ).toBeVisible();
    const calendar = screen
      .getByRole("heading", { name: "Attendance Calendar" })
      .closest("article")!;
    expect(
      within(calendar).getByRole("heading", { name: "December 2026" }),
    ).toBeVisible();

    fireEvent.click(
      screen.getByRole("button", { name: "Open January attendance" }),
    );
    expect(
      await screen.findByText(/Blake · Saturday, January 2, 2027/),
    ).toBeVisible();
    expect(
      within(calendar).getByRole("heading", { name: "January 2027" }),
    ).toBeVisible();
  });

  it("returns to the selected student and day in view mode without reopening or saving", async () => {
    arrange();
    const save = vi.spyOn(apiClient, "upsertHomeschoolAttendance");
    render(
      <MemoryRouter
        initialEntries={["/homeschool?attendance=2027-01-02&child=2&mode=view"]}
      >
        <HomeschoolPage />
        <RouteState />
      </MemoryRouter>,
    );

    const calendar = (
      await screen.findByRole("heading", { name: "Attendance Calendar" })
    ).closest("article")!;
    await waitFor(() =>
      expect(within(calendar).getByLabelText("Child")).toHaveValue("2"),
    );
    const focusedDay = within(calendar).getByRole("button", {
      name: "2027-01-02, no attendance recorded",
    });
    expect(focusedDay).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(focusedDay);
    expect(
      await screen.findByText(/Blake · Saturday, January 2, 2027/),
    ).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(
      "/homeschool?attendance=2027-01-02&child=2",
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("publishes two-page Calendar plans only after complete terminal coverage", async () => {
    arrange();
    vi.mocked(useAuth).mockReturnValue({
      ...auth(),
      moduleKeys: ["homeschool", "calendar"],
    });
    vi.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "Europe/Berlin",
      default_member_id: "parent:70",
    });
    const terminalPage =
      deferred<Awaited<ReturnType<typeof apiClient.calendarRange>>>();
    const range = vi
      .spyOn(apiClient, "calendarRange")
      .mockImplementationOnce(async ({ start, end, timezone }) => ({
        occurrences: [
          plannedOccurrence({
            childId: 1,
            date: "2026-12-18",
            eventId: "first-page",
          }),
          plannedOccurrence({
            childId: 2,
            date: "2026-12-18",
            eventId: "other-child",
          }),
        ],
        source_summaries: [{ layer: "events", status: "partial", count: 2 }],
        coverage: { start, end, timezone, complete: false },
        next_cursor: "page-two",
      }))
      .mockReturnValueOnce(terminalPage.promise);
    const save = vi.spyOn(apiClient, "upsertHomeschoolAttendance");

    render(
      <MemoryRouter>
        <HomeschoolPage />
        <RouteState />
      </MemoryRouter>,
    );

    await waitFor(() => expect(range).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/^Planned ·/)).not.toBeInTheDocument();
    const secondRequest = range.mock.calls[1]?.[0];
    terminalPage.resolve({
      occurrences: [
        plannedOccurrence({
          childId: 1,
          date: "2026-12-19",
          eventId: "last-page",
        }),
      ],
      source_summaries: [{ layer: "events", status: "complete", count: 1 }],
      coverage: {
        start: secondRequest?.start ?? "",
        end: secondRequest?.end ?? "",
        timezone: secondRequest?.timezone ?? "",
        complete: true,
      },
      next_cursor: null,
    });

    expect(
      await screen.findByRole("link", { name: "Planned · Plan first-page" }),
    ).toBeVisible();
    const lastPagePlan = screen.getByRole("link", {
      name: "Planned · Plan last-page",
    });
    expect(lastPagePlan).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Planned · Plan other-child" }),
    ).not.toBeInTheDocument();
    expect(range).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: "page-two" }),
    );
    fireEvent.click(lastPagePlan);
    expect(screen.getByLabelText("Current route")).toHaveTextContent(
      "/calendar?event=last-page&occurrence=last-page-occurrence",
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects partial Calendar coverage instead of showing an incomplete plan", async () => {
    arrange();
    vi.mocked(useAuth).mockReturnValue({
      ...auth(),
      moduleKeys: ["homeschool", "calendar"],
    });
    vi.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "Europe/Berlin",
      default_member_id: "parent:70",
    });
    const range = vi
      .spyOn(apiClient, "calendarRange")
      .mockImplementation(async ({ start, end, timezone }) => ({
        occurrences: [
          {
            event_id: "partial-event",
            event_version: 1,
            original_occurrence_key: "partial-occurrence",
            original_start_local: "2026-12-18T10:00",
            display_start: "2026-12-18T10:00",
            display_end: "2026-12-18T11:00",
            display_start_date: "2026-12-18",
            display_end_date_exclusive: "2026-12-19",
            timezone: "Europe/Berlin",
            all_day: false,
            title: "Incomplete plan",
            scope: "selected",
            status: "confirmed",
            busy_mode: "busy",
            tags: [],
            participant_member_ids: [],
            viewer_member_ids: [],
            driver_member_ids: [],
            has_conflict: false,
            source_kinds: ["event"],
            school_link: {
              student_member_ids: [],
              subject_ids: [],
              attendance_backrefs: [
                {
                  child_id: "1",
                  date: "2026-12-18",
                  href: "/homeschool?attendance=2026-12-18&child=1",
                  can_view: true,
                  can_edit: true,
                },
              ],
            },
            allowed_actions: ["view"],
          },
        ],
        source_summaries: [{ layer: "events", status: "partial", count: 1 }],
        coverage: { start, end, timezone, complete: false },
        next_cursor: null,
      }));

    render(
      <MemoryRouter>
        <HomeschoolPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(range).toHaveBeenCalled());
    expect(
      screen.queryByRole("link", { name: "Planned · Incomplete plan" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    "/homeschool?attendance=2026-12-18",
    "/homeschool?attendance=2026-12-18&child=999",
    "/homeschool?attendance=2026-12-18&child=3",
    "/homeschool?attendance=not-a-date&child=2",
    "/homeschool?attendance=2026-12-18&child=calendar-member-uuid",
  ])(
    "does not fall back to another student for invalid handoff %s",
    async (route) => {
      arrange();
      render(
        <MemoryRouter initialEntries={[route]}>
          <HomeschoolPage />
        </MemoryRouter>,
      );
      const calendar = (
        await screen.findByRole("heading", {
          name: "Attendance Calendar",
        })
      ).closest("article")!;
      await waitFor(() =>
        expect(within(calendar).getByLabelText("Child")).toHaveValue(""),
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it("keeps a view-only handoff on the requested student without opening an editor", async () => {
    arrange(false);
    render(
      <MemoryRouter
        initialEntries={["/homeschool?attendance=2026-12-18&child=2"]}
      >
        <HomeschoolPage />
      </MemoryRouter>,
    );
    const calendar = (
      await screen.findByRole("heading", {
        name: "Attendance Calendar",
      })
    ).closest("article")!;
    await waitFor(() =>
      expect(within(calendar).getByLabelText("Child")).toHaveValue("2"),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByText("View attendance for the selected child."),
    ).toBeVisible();
  });

  it("clears the handed-off student and editor when the household changes", async () => {
    arrange();
    const view = render(
      <MemoryRouter
        initialEntries={["/homeschool?attendance=2026-12-18&child=2"]}
      >
        <HomeschoolPage />
      </MemoryRouter>,
    );

    const calendar = (
      await screen.findByRole("heading", { name: "Attendance Calendar" })
    ).closest("article")!;
    await waitFor(() =>
      expect(within(calendar).getByLabelText("Child")).toHaveValue("2"),
    );
    const dialog = await screen.findByRole("dialog", { name: "Attendance" });
    expect(
      within(dialog).getByText(/Blake · Friday, December 18, 2026/),
    ).toBeVisible();
    expect(
      within(calendar).getByRole("button", {
        name: "2026-12-18, no attendance recorded",
      }),
    ).toHaveAttribute("aria-pressed", "true");

    vi.mocked(useAuth).mockReturnValue(auth(true, 8));
    vi.mocked(apiClient.listChildren).mockResolvedValue([
      { id: 4, household_id: 8, name: "Drew", active: true },
    ]);
    view.rerender(
      <MemoryRouter>
        <HomeschoolPage />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(within(calendar).getByLabelText("Child")).toHaveValue("4"),
    );
    expect(within(calendar).getByLabelText("Child")).toHaveDisplayValue("Drew");
    expect(
      within(calendar).queryByRole("option", { name: "Blake" }),
    ).not.toBeInTheDocument();
    expect(
      within(calendar).queryByRole("button", { pressed: true }),
    ).not.toBeInTheDocument();
    expect(document.querySelector("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Blake · Friday, December 18, 2026/),
    ).not.toBeInTheDocument();
  });
});
