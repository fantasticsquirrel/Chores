import type { CalendarOccurrence } from "@family-manager/family-api";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { AttendanceCalendar } from "./AttendanceCalendar";

const commonProps = {
  saving: false,
  canManage: true,
  calendarYearMonth: "2026-09",
  calendarChildId: "1",
  children: [{ id: 1, household_id: 7, name: "Maya", active: true }],
  selectedChildComments: [],
  selectedDate: null,
  onMonthChange: vi.fn(),
  onChildChange: vi.fn(),
  onDaySelect: vi.fn(),
  onClearAttendance: vi.fn(),
  onClearDayComment: vi.fn(),
};

it("renders solid subject circles with maximal black-or-white text contrast", () => {
  render(
    <AttendanceCalendar
      {...commonProps}
      subjects={[
        {
          id: 10,
          household_id: 7,
          name: "Night",
          color: "#000000",
          active: true,
        },
        {
          id: 11,
          household_id: 7,
          name: "Light",
          color: "#ffffff",
          active: true,
        },
      ]}
      selectedChildAttendance={[
        {
          id: 20,
          household_id: 7,
          child_id: 1,
          subject_id: 10,
          date: "2026-09-01",
          present: true,
          comment: "",
        },
        {
          id: 21,
          household_id: 7,
          child_id: 1,
          subject_id: 11,
          date: "2026-09-01",
          present: true,
          comment: "",
        },
      ]}
    />,
  );

  expect(screen.getByTitle("Night: Present")).toHaveStyle({
    backgroundColor: "#000000",
    color: "#ffffff",
  });
  expect(screen.getByTitle("Light: Present")).toHaveStyle({
    backgroundColor: "#ffffff",
    color: "#000000",
  });
});

it("uses the shared compact select for the child calendar filter", () => {
  render(
    <AttendanceCalendar
      {...commonProps}
      subjects={[]}
      selectedChildAttendance={[]}
    />,
  );

  expect(screen.getByRole("combobox", { name: "Child" })).toHaveClass(
    "ui-control",
    "ui-select",
    "ui-control--compact",
  );
});

it("shows planned school events separately and links to the exact occurrence", () => {
  render(
    <MemoryRouter>
      <AttendanceCalendar
        {...commonProps}
        subjects={[]}
        selectedChildAttendance={[]}
        plannedOccurrences={[
          {
            event_id: "event/opaque",
            event_version: 2,
            original_occurrence_key: "original key",
            original_start_local: "2026-09-01T10:00",
            display_start: "2026-09-01T10:00",
            display_end: "2026-09-01T11:00",
            display_start_date: "2026-09-01",
            display_end_date_exclusive: "2026-09-02",
            timezone: "Europe/Berlin",
            all_day: false,
            title: "Nature study",
            scope: "selected",
            status: "confirmed",
            busy_mode: "busy",
            tags: ["school"],
            participant_member_ids: ["child:1"],
            viewer_member_ids: [],
            driver_member_ids: [],
            has_conflict: false,
            source_kinds: ["event"],
            school_link: {
              student_member_ids: ["child:1"],
              subject_ids: [],
              attendance_backrefs: [
                {
                  child_id: "1",
                  date: "2026-09-01",
                  href: "/homeschool?attendance=2026-09-01&child=1",
                  can_view: true,
                  can_edit: true,
                },
              ],
            },
            allowed_actions: ["view"],
          },
        ]}
      />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole("link", { name: "Planned · Nature study" }),
  ).toHaveAttribute(
    "href",
    "/calendar?event=event%2Fopaque&occurrence=original+key&return=%2Fhomeschool%3Fattendance%3D2026-09-01%26child%3D1%26mode%3Dview",
  );
  expect(
    screen.getByRole("button", { name: /2026-09-01.*1 planned/ }),
  ).toHaveTextContent("1");
});

it("uses authorized dated backrefs for overnight and moved planned occurrences", () => {
  const overnight: CalendarOccurrence = {
    event_id: "overnight/event",
    event_version: 3,
    original_occurrence_key: "moved occurrence",
    original_start_local: "2026-12-31T22:00",
    display_start: "2027-01-01T22:00",
    display_end: "2027-01-03T00:00",
    display_start_date: "2027-01-01",
    display_end_date_exclusive: "2027-01-03",
    timezone: "Europe/Berlin",
    all_day: false,
    title: "Overnight literature retreat",
    scope: "selected",
    status: "confirmed",
    busy_mode: "busy",
    tags: ["school"],
    participant_member_ids: ["calendar-child-b"],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    school_link: {
      student_member_ids: ["calendar-child-b"],
      subject_ids: [],
      attendance_backrefs: [
        {
          child_id: "2",
          date: "2027-01-01",
          href: "/homeschool?attendance=2027-01-01&child=2",
          can_view: true,
          can_edit: true,
        },
        {
          child_id: "2",
          date: "2027-01-02",
          href: "/homeschool?attendance=2027-01-02&child=2",
          can_view: true,
          can_edit: true,
        },
        {
          child_id: "1",
          date: "2027-01-02",
          href: "/homeschool?attendance=2027-01-02&child=1",
          can_view: true,
          can_edit: true,
        },
      ],
    },
    allowed_actions: ["view", "update"],
  };

  render(
    <MemoryRouter>
      <AttendanceCalendar
        {...commonProps}
        calendarYearMonth="2027-01"
        calendarChildId="2"
        children={[
          ...commonProps.children,
          { id: 2, household_id: 7, name: "Blake", active: true },
        ]}
        subjects={[]}
        selectedChildAttendance={[]}
        plannedOccurrences={[
          overnight,
          overnight,
          {
            ...overnight,
            event_id: "denied",
            school_link: {
              ...overnight.school_link!,
              attendance_backrefs: [
                {
                  child_id: "2",
                  date: "2027-01-02",
                  href: "/homeschool?attendance=2027-01-02&child=2",
                  can_view: false,
                  can_edit: false,
                },
              ],
            },
          },
          { ...overnight, event_id: "cancelled", status: "cancelled" },
        ]}
      />
    </MemoryRouter>,
  );

  const januarySecond = screen
    .getByRole("button", { name: /2027-01-02.*1 planned/ })
    .closest<HTMLElement>(".homeschool-calendar-cell");
  expect(januarySecond).not.toBeNull();
  const link = within(januarySecond!).getByRole("link", {
    name: "Planned · Overnight literature retreat",
  });
  expect(link).toHaveAttribute(
    "href",
    "/calendar?event=overnight%2Fevent&occurrence=moved+occurrence&return=%2Fhomeschool%3Fattendance%3D2027-01-02%26child%3D2%26mode%3Dview",
  );
  expect(
    within(januarySecond!).queryByRole("link", { name: /denied/i }),
  ).not.toBeInTheDocument();
});

it("keeps every authorized planned occurrence reachable", () => {
  const plans = Array.from({ length: 4 }, (_, index) => ({
    event_id: `event-${index}`,
    event_version: 1,
    original_occurrence_key: `occurrence-${index}`,
    original_start_local: "2026-09-01T10:00",
    display_start: "2026-09-01T10:00",
    display_end: "2026-09-01T11:00",
    display_start_date: "2026-09-01",
    display_end_date_exclusive: "2026-09-02",
    timezone: "Europe/Berlin",
    all_day: false,
    title: `Plan ${index}`,
    scope: "selected" as const,
    status: "confirmed" as const,
    busy_mode: "busy" as const,
    tags: [],
    participant_member_ids: [],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event" as const],
    school_link: {
      student_member_ids: [],
      subject_ids: [],
      attendance_backrefs: [
        {
          child_id: "1",
          date: "2026-09-01",
          href: "/homeschool?attendance=2026-09-01&child=1",
          can_view: true,
          can_edit: true,
        },
      ],
    },
    allowed_actions: ["view" as const],
  }));

  render(
    <MemoryRouter>
      <AttendanceCalendar
        {...commonProps}
        subjects={[]}
        selectedChildAttendance={[]}
        plannedOccurrences={plans}
      />
    </MemoryRouter>,
  );

  expect(screen.getAllByRole("link", { name: /^Planned · Plan/ })).toHaveLength(
    4,
  );
});
