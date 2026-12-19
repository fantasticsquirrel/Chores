import type {
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { afterEach, expect, it, jest } from "@jest/globals";

import { groupCalendarItems } from "../lib/calendarPresentation";
import { CalendarViews } from "./CalendarViews";

afterEach(() => {
  jest.useRealTimers();
});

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
    id: "parent-b",
    kind: "parent",
    display_name: "Blake",
    accent: "#222222",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

function occurrence(
  input: Partial<CalendarOccurrence> &
    Pick<CalendarOccurrence, "event_id" | "title">,
): CalendarOccurrence {
  return {
    event_version: 1,
    original_occurrence_key: `${input.event_id}@2026-12-18T10:00`,
    original_start_local: "2026-12-18T10:00",
    display_start: "2026-12-18T10:00",
    display_end: "2026-12-18T11:00",
    display_start_date: "2026-12-18",
    display_end_date_exclusive: "2026-12-19",
    timezone: "Europe/Berlin",
    all_day: false,
    scope: "selected",
    status: "confirmed",
    busy_mode: "busy",
    tags: [],
    participant_member_ids: ["child-a"],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    allowed_actions: ["view"],
    ...input,
  };
}

function renderViews({
  events,
  layers = [],
  mode = "day",
  selectedDate = "2026-12-19",
  weekStart = "MO",
}: {
  events: CalendarOccurrence[];
  layers?: CalendarLayerItem[];
  mode?: "day" | "week" | "month";
  selectedDate?: string;
  weekStart?: "MO" | "SU";
}) {
  const onOpenEvent = jest.fn();
  const view = render(
    <CalendarViews
      anchor="2026-12-19"
      grouped={groupCalendarItems(events, layers)}
      members={members}
      mode={mode}
      onOpenAttendance={jest.fn()}
      onOpenEvent={onOpenEvent}
      onOpenLayer={jest.fn()}
      onSelectDate={jest.fn()}
      selectedDate={selectedDate}
      timeFormat="12h"
      today="2026-12-19"
      weekStart={weekStart}
    />,
  );
  return { onOpenEvent, ...view };
}

it("separates all-day plans and opens an overnight continuation with the original occurrence", () => {
  const overnight = occurrence({
    event_id: "overnight",
    original_occurrence_key: "overnight-original",
    title: "Hospital shift",
    display_start: "2026-12-18T23:00",
    display_end: "2026-12-19T01:00",
    display_end_date_exclusive: "2026-12-20",
    participant_member_ids: ["parent-b"],
  });
  const trip = occurrence({
    event_id: "trip",
    title: "Family trip",
    all_day: true,
    display_start: "2026-12-18T00:00",
    display_end: "2026-12-21T00:00",
    display_end_date_exclusive: "2026-12-21",
    participant_member_ids: ["child-a", "parent-b"],
  });

  const { onOpenEvent } = renderViews({ events: [overnight, trip] });

  expect(screen.getByText("All day")).toBeTruthy();
  expect(screen.getByText("Schedule")).toBeTruthy();
  expect(screen.getByText("Continues · until 1:00 AM")).toBeTruthy();
  expect(screen.getByText("Continues · All day")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: /Open Hospital shift/ }));
  expect(onOpenEvent).toHaveBeenCalledTimes(1);
  expect(onOpenEvent).toHaveBeenCalledWith(overnight);
});

it("keeps the seven-day strip touchable with Monday and Sunday starts", () => {
  const first = renderViews({ events: [], mode: "week", weekStart: "MO" });
  expect(screen.getAllByRole("tab")).toHaveLength(7);
  expect(screen.getByRole("tab", { name: /14/ })).toBeTruthy();
  first.unmount();

  renderViews({ events: [], mode: "week", weekStart: "SU" });
  expect(screen.getAllByRole("tab")).toHaveLength(7);
  expect(screen.getByRole("tab", { name: /13/ })).toBeTruthy();
});

it("shows a multi-day continuation in the selected month day agenda", () => {
  const trip = occurrence({
    event_id: "month-trip",
    title: "Mountain trip",
    all_day: true,
    display_start: "2026-12-18T00:00",
    display_end: "2026-12-21T00:00",
    display_end_date_exclusive: "2026-12-21",
  });
  renderViews({ events: [trip], mode: "month" });

  expect(screen.getByRole("button", { name: /Dec 19.*1 item/ })).toBeTruthy();
  expect(screen.getByText("Mountain trip")).toBeTruthy();
  expect(screen.getByText("Continues · All day")).toBeTruthy();
});

it("keeps overlapping authorized people readable on the same day", () => {
  const sharedTime = {
    display_start: "2026-12-19T10:00",
    display_end: "2026-12-19T11:00",
    display_start_date: "2026-12-19",
    display_end_date_exclusive: "2026-12-20",
  };
  const avery = occurrence({
    event_id: "a",
    title: "Avery lesson",
    ...sharedTime,
  });
  const blake = occurrence({
    event_id: "b",
    title: "Blake appointment",
    participant_member_ids: ["parent-b"],
    ...sharedTime,
  });
  renderViews({ events: [avery, blake] });

  expect(screen.getByText("Avery lesson")).toBeTruthy();
  expect(screen.getByText("Blake appointment")).toBeTruthy();
  expect(screen.getByText("Avery")).toBeTruthy();
  expect(screen.getByText("Blake")).toBeTruthy();
});

it("keeps chore tasks collapsed until requested", () => {
  const chore: CalendarLayerItem = {
    id: "chore-1",
    layer: "chores",
    date: "2026-12-19",
    end_date_exclusive: "2026-12-20",
    title: "Feed the cat",
    member_ids: ["child-a"],
    status: "available",
    informational: true,
    projected: true,
    href: "/chores/1",
  };
  renderViews({ events: [], layers: [chore] });

  expect(screen.queryByText("Feed the cat")).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Show tasks (1)" }));
  expect(screen.getByText("Feed the cat")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Hide tasks (1)" })).toBeTruthy();
});

it("shows live Now and Next for Today, including an overnight continuation", () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-18T23:30:00Z"));
  const overnight = occurrence({
    event_id: "overnight-now",
    title: "Night train",
    display_start: "2026-12-18T23:00",
    display_end: "2026-12-19T01:00",
    display_start_date: "2026-12-18",
    display_end_date_exclusive: "2026-12-20",
  });
  const next = occurrence({
    event_id: "next-plan",
    title: "Early breakfast",
    display_start: "2026-12-19T01:30",
    display_end: "2026-12-19T02:00",
    display_start_date: "2026-12-19",
    display_end_date_exclusive: "2026-12-20",
  });
  const overlap = occurrence({
    event_id: "overlap-now",
    title: "Late study",
    display_start: "2026-12-19T00:15",
    display_end: "2026-12-19T00:45",
    display_start_date: "2026-12-19",
    display_end_date_exclusive: "2026-12-20",
  });

  renderViews({ events: [overnight, overlap, next] });

  expect(screen.getByText("Now · Night train, Late study")).toBeTruthy();
  expect(screen.getByText("Next · Early breakfast at 1:30 AM")).toBeTruthy();
  expect(screen.getByText("Continues · until 1:00 AM")).toBeTruthy();
});

it("does not invent an audience label when authorized member details are absent", () => {
  renderViews({
    events: [
      occurrence({
        event_id: "private-incomplete",
        title: "Private plan",
        display_start: "2026-12-19T10:00",
        display_end: "2026-12-19T11:00",
        display_start_date: "2026-12-19",
        display_end_date_exclusive: "2026-12-20",
        participant_member_ids: ["member-not-returned"],
      }),
    ],
  });

  expect(screen.queryByText("Authorized audience")).toBeNull();
  expect(screen.getByText("Private plan")).toBeTruthy();
});
