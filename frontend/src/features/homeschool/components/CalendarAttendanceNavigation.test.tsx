import type {
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { CalendarEventDetail } from "../../calendar/components/CalendarEventDetail";
import { CalendarBoard } from "../../calendar/components/CalendarBoard";

const members: CalendarMember[] = [
  {
    id: "child-a",
    kind: "child",
    display_name: "Avery",
    accent: "#111111",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "child-b",
    kind: "child",
    display_name: "Blake",
    accent: "#222222",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "child-c",
    kind: "child",
    display_name: "Casey",
    accent: "#333333",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

const occurrence: CalendarOccurrence = {
  event_id: "event-b",
  event_version: 4,
  original_occurrence_key: "moved-b",
  original_start_local: "2026-12-17T10:00",
  display_start: "2026-12-18T10:00",
  display_end: "2026-12-18T12:00",
  display_start_date: "2026-12-18",
  display_end_date_exclusive: "2026-12-19",
  timezone: "UTC",
  all_day: false,
  title: "Museum study",
  scope: "selected",
  status: "confirmed",
  busy_mode: "busy",
  tags: [],
  participant_member_ids: ["child-b", "child-c"],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event"],
  school_link: {
    student_member_ids: ["child-b", "child-c"],
    subject_ids: [],
    attendance_backrefs: [
      {
        child_id: "22",
        date: "2026-12-18",
        href: "/homeschool?attendance=2026-12-18&child=22",
        can_view: true,
        can_edit: true,
      },
      {
        child_id: "33",
        date: "2026-12-18",
        href: "/homeschool?attendance=2026-12-18&child=33",
        can_view: true,
        can_edit: true,
      },
    ],
  },
  allowed_actions: ["view"],
};

describe("Calendar attendance choices", () => {
  it("routes attendance layers through the deployed basename", () => {
    render(
      <MemoryRouter
        basename="/chore"
        initialEntries={["/chore/calendar?date=2026-12-18&view=day"]}
      >
        <CalendarBoard
          anchor="2026-12-18"
          mode="day"
          weekStart="MO"
          timeFormat="24h"
          today="2026-12-18"
          occurrences={[]}
          layerItems={[
            {
              id: "attendance:1",
              layer: "attendance",
              date: "2026-12-18",
              end_date_exclusive: "2026-12-19",
              title: "Science",
              member_ids: ["child-b"],
              status: "present",
              informational: true,
              href: "/homeschool?attendance=2026-12-18&child=22",
            },
          ]}
          members={members}
          loading={false}
          onSelectOccurrence={vi.fn()}
          onSelectDate={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: /Science/ })).toHaveAttribute(
      "href",
      "/chore/homeschool?attendance=2026-12-18&child=22&return=%2Fcalendar%3Fdate%3D2026-12-18%26view%3Dday",
    );
  });

  it("offers each linked student instead of silently choosing the first", () => {
    render(
      <MemoryRouter
        initialEntries={[
          "/calendar?date=2026-12-18&event=event-b&occurrence=moved-b&members=child-b",
        ]}
      >
        <CalendarEventDetail
          occurrence={occurrence}
          event={null}
          members={members}
          timeFormat="24h"
          loading={false}
          busy={false}
          canWrite
          error={null}
          onClose={vi.fn()}
          onEdit={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          onRestore={vi.fn()}
          onRsvp={vi.fn()}
          onRequestChange={vi.fn()}
        />
      </MemoryRouter>,
    );

    const blake = screen.getByRole("link", {
      name: "Record attendance for Blake on Dec 18",
    });
    const casey = screen.getByRole("link", {
      name: "Record attendance for Casey on Dec 18",
    });
    expect(blake).toHaveAttribute("href", expect.stringContaining("child=22"));
    expect(casey).toHaveAttribute("href", expect.stringContaining("child=33"));
    expect(blake).toHaveAttribute(
      "href",
      expect.stringContaining("occurrence%3Dmoved-b"),
    );
  });

  it("does not render a handoff for a crossed child selection", () => {
    render(
      <MemoryRouter>
        <CalendarEventDetail
          occurrence={{
            ...occurrence,
            school_link: {
              ...occurrence.school_link!,
              attendance_backrefs: [
                {
                  child_id: "22",
                  date: "2026-12-18",
                  href: "/homeschool?attendance=2026-12-18&child=33",
                  can_view: true,
                  can_edit: true,
                },
              ],
            },
          }}
          event={null}
          members={members}
          timeFormat="24h"
          loading={false}
          busy={false}
          canWrite
          error={null}
          onClose={vi.fn()}
          onEdit={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          onRestore={vi.fn()}
          onRsvp={vi.fn()}
          onRequestChange={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/attendance for/i)).not.toBeInTheDocument();
  });
});
