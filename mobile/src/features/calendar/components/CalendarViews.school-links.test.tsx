import { fireEvent, render, screen } from "@testing-library/react-native";
import { expect, it, jest } from "@jest/globals";
import type {
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";

import { CalendarViews } from "./CalendarViews";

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

it("routes the explicit student choice instead of silently choosing the first", () => {
  const onOpenAttendance = jest.fn();
  render(
    <CalendarViews
      anchor="2026-12-18"
      grouped={{
        "2026-12-18": [
          {
            kind: "event",
            key: "event-b:moved-b",
            date: "2026-12-18",
            value: occurrence,
          },
        ],
      }}
      members={members}
      mode="day"
      selectedDate="2026-12-18"
      timeFormat="24h"
      today="2026-12-18"
      weekStart="MO"
      onOpenAttendance={onOpenAttendance}
      onOpenEvent={jest.fn()}
      onOpenLayer={jest.fn()}
      onSelectDate={jest.fn()}
    />,
  );

  fireEvent.press(
    screen.getByLabelText("Record attendance for Casey on 2026-12-18"),
  );
  expect(onOpenAttendance).toHaveBeenCalledWith(
    occurrence,
    occurrence.school_link?.attendance_backrefs[1],
  );
});
