import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { apiClient } from "../../api/client";
import type { AuthSessionResponse, FamilyModule } from "../../api/models";
import { ModuleAccessProvider } from "../../modules/ModuleAccessContext";
import { HomeschoolScreen } from "./HomeschoolScreen";

const session: AuthSessionResponse = {
  csrf_token: "mobile-csrf",
  user: {
    child_id: null,
    email: "parent@example.com",
    household_id: 7,
    id: 2,
    is_household_owner: true,
    role: "PARENT",
  },
};
const modules: FamilyModule[] = [
  {
    description: "School records and reporting.",
    key: "homeschool",
    name: "Homeschool",
  },
];
const modulesWithCalendar: FamilyModule[] = [
  ...modules,
  {
    description: "Family plans.",
    key: "calendar",
    name: "Calendar",
    can_manage: false,
  },
];

function arrangeEmptyLoad() {
  jest.spyOn(apiClient, "listChildren").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolSemesters").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolSubjects").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolAttendance").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolDayComments").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolGrades").mockResolvedValue([]);
}

function arrangeStudents() {
  jest.spyOn(apiClient, "listChildren").mockResolvedValue([
    { id: 1, household_id: 7, name: "Avery", active: true },
    { id: 2, household_id: 7, name: "Blake", active: true },
    { id: 3, household_id: 7, name: "Casey", active: false },
  ]);
  jest.spyOn(apiClient, "listHomeschoolSemesters").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolSubjects").mockResolvedValue([
    {
      id: 8,
      household_id: 7,
      name: "Science",
      color: "#1d4ed8",
      active: true,
    },
  ]);
  jest.spyOn(apiClient, "listHomeschoolAttendance").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolDayComments").mockResolvedValue([]);
  jest.spyOn(apiClient, "listHomeschoolGrades").mockResolvedValue([]);
}

describe("HomeschoolScreen", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps role and module gating at the screen boundary", () => {
    const listChildren = jest.spyOn(apiClient, "listChildren");

    render(<HomeschoolScreen modules={[]} session={session} />);

    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(
      screen.getByText("Homeschool is not enabled for this account."),
    ).toBeTruthy();
    expect(listChildren).not.toHaveBeenCalled();
  });

  it("does not treat a child session as homeschool module access", () => {
    const listChildren = jest.spyOn(apiClient, "listChildren");
    const childSession: AuthSessionResponse = {
      ...session,
      user: {
        ...session.user,
        child_id: 3,
        is_household_owner: false,
        role: "CHILD",
      },
    };

    render(<HomeschoolScreen modules={modules} session={childSession} />);

    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(listChildren).not.toHaveBeenCalled();
  });

  it("preserves section navigation and setup card order", async () => {
    arrangeEmptyLoad();

    render(<HomeschoolScreen modules={modules} session={session} />);

    expect(await screen.findByText("Calendar Review")).toBeTruthy();
    fireEvent.press(screen.getByText("Setup"));
    const headings = screen
      .getAllByText(/New Semester|New Subject|Semesters|Subjects/)
      .map((node) => node.props.children);
    expect(headings).toEqual([
      "New Semester",
      "New Subject",
      "Semesters",
      "Subjects",
    ]);
    fireEvent.press(screen.getByText("Attend"));
    expect(screen.getByText("Attendance Entry")).toBeTruthy();
    fireEvent.press(screen.getByText("Notes"));
    expect(screen.getByText("Day Comment")).toBeTruthy();
    fireEvent.press(screen.getByText("Grades"));
    expect(screen.getByText("Grade Entry")).toBeTruthy();
  });

  it("preserves the homeschool load error state", async () => {
    arrangeEmptyLoad();
    jest
      .spyOn(apiClient, "listChildren")
      .mockRejectedValue(new Error("network unavailable"));

    render(<HomeschoolScreen modules={modules} session={session} />);

    expect(
      await screen.findByText(
        "Could not load homeschool data: network unavailable",
      ),
    ).toBeTruthy();
  });

  it("opens child B of three on the handed-off date without saving", async () => {
    arrangeStudents();
    const save = jest.spyOn(apiClient, "upsertHomeschoolAttendance");
    render(
      <ModuleAccessProvider module={{ ...modules[0], can_manage: true }}>
        <HomeschoolScreen
          initialAttendance={{ childId: 2, date: "2026-12-18" }}
          modules={modules}
          session={session}
        />
      </ModuleAccessProvider>,
    );

    expect(await screen.findByText("Attendance for Blake")).toBeTruthy();
    expect(screen.getAllByText("2026-12-18").length).toBeGreaterThan(0);
    expect(save).not.toHaveBeenCalled();
  });

  it("loads every authorized planned occurrence on its attendance day for the selected student", async () => {
    arrangeStudents();
    const onOpenCalendar = jest.fn();
    const save = jest.spyOn(apiClient, "upsertHomeschoolAttendance");
    const calendarMembers = jest
      .spyOn(apiClient, "calendarMembers")
      .mockResolvedValue({
        members: [],
        timezone: "America/Chicago",
        default_member_id: "parent-member",
      });
    const calendarRange = jest
      .spyOn(apiClient, "calendarRange")
      .mockResolvedValueOnce({
        occurrences: [
          {
            event_id: "field-trip",
            original_occurrence_key: "moved-occurrence",
            title: "Field trip",
            status: "confirmed",
            school_link: {
              student_member_ids: ["student-member-b"],
              subject_ids: [],
              attendance_backrefs: [
                {
                  child_id: "2",
                  date: "2026-12-20",
                  href: "/homeschool?attendance=2026-12-20&child=2",
                  can_view: true,
                  can_edit: false,
                },
              ],
            },
          },
        ],
        source_summaries: [{ layer: "events", status: "partial", count: 1 }],
        coverage: {
          start: "2026-11-29",
          end: "2027-01-10",
          timezone: "America/Chicago",
          complete: false,
        },
        next_cursor: "second-page",
      } as never)
      .mockResolvedValueOnce({
        occurrences: [
          {
            event_id: "overnight",
            original_occurrence_key: "overnight-occurrence",
            title: "Overnight camp",
            status: "confirmed",
            school_link: {
              student_member_ids: ["student-member-b"],
              subject_ids: [],
              attendance_backrefs: [
                {
                  child_id: "2",
                  date: "2026-12-20",
                  href: "/homeschool?attendance=2026-12-20&child=2",
                  can_view: true,
                  can_edit: false,
                },
                {
                  child_id: "2",
                  date: "2026-12-21",
                  href: "/homeschool?attendance=2026-12-21&child=2",
                  can_view: true,
                  can_edit: false,
                },
                {
                  child_id: "1",
                  date: "2026-12-20",
                  href: "/homeschool?attendance=2026-12-20&child=1",
                  can_view: true,
                  can_edit: true,
                },
              ],
            },
          },
        ],
        source_summaries: [{ layer: "events", status: "complete", count: 1 }],
        coverage: {
          start: "2026-11-29",
          end: "2027-01-10",
          timezone: "America/Chicago",
          complete: true,
        },
        next_cursor: null,
      } as never);

    render(
      <HomeschoolScreen
        initialAttendance={{
          childId: 2,
          date: "2026-12-20",
          openEditor: false,
        }}
        modules={modulesWithCalendar}
        onOpenCalendar={onOpenCalendar}
        session={session}
      />,
    );

    await waitFor(() => expect(calendarMembers).toHaveBeenCalled());
    await waitFor(() => expect(calendarRange).toHaveBeenCalled());
    expect(await screen.findByText("Planned · Field trip")).toBeTruthy();
    expect(screen.getAllByText("Planned · Overnight camp")).toHaveLength(2);
    fireEvent.press(screen.getAllByText("Planned · Overnight camp")[0]);
    expect(onOpenCalendar).toHaveBeenCalledWith({
      childId: 2,
      date: "2026-12-20",
      eventId: "overnight",
      originalOccurrenceKey: "overnight-occurrence",
      title: "Overnight camp",
    });
    expect(apiClient.calendarRange).toHaveBeenCalledWith(
      expect.objectContaining({
        start: "2026-11-29",
        end: "2027-01-10",
        timezone: "America/Chicago",
        limit: 500,
        filter: expect.objectContaining({
          homeschool_only: true,
          member_ids: [],
        }),
      }),
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(apiClient.calendarRange).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: "second-page" }),
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(screen.queryByText(/Attendance for /)).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it.each([3, 999])(
    "does not fall back to another student for invalid child %s",
    async (childId) => {
      arrangeStudents();
      render(
        <ModuleAccessProvider module={{ ...modules[0], can_manage: true }}>
          <HomeschoolScreen
            initialAttendance={{ childId, date: "2026-12-18" }}
            modules={modules}
            session={session}
          />
        </ModuleAccessProvider>,
      );
      expect(await screen.findByText("Calendar Review")).toBeTruthy();
      expect(screen.queryByText(/Attendance for /)).toBeNull();
    },
  );

  it("clears the handed-off attendance editor when the account scope changes", async () => {
    arrangeStudents();
    const view = render(
      <ModuleAccessProvider module={{ ...modules[0], can_manage: true }}>
        <HomeschoolScreen
          initialAttendance={{ childId: 2, date: "2026-12-18" }}
          modules={modules}
          session={session}
        />
      </ModuleAccessProvider>,
    );
    expect(await screen.findByText("Attendance for Blake")).toBeTruthy();

    view.rerender(
      <ModuleAccessProvider module={{ ...modules[0], can_manage: true }}>
        <HomeschoolScreen
          initialAttendance={{ childId: 2, date: "2026-12-18" }}
          modules={modules}
          session={{
            ...session,
            user: { ...session.user, id: 8, household_id: 8 },
          }}
        />
      </ModuleAccessProvider>,
    );

    expect(await screen.findByText("Calendar Review")).toBeTruthy();
    expect(screen.queryByText(/Attendance for /)).toBeNull();
  });
});
