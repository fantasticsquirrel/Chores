import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type {
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";
import { MemoryRouter } from "react-router-dom";

import { useHouseholdCalendarClock } from "../hooks/useHouseholdCalendarClock";
import { CalendarBoard } from "./CalendarBoard";

const members: CalendarMember[] = [
  {
    id: "child:1",
    kind: "child",
    display_name: "Jo",
    accent: "#2a9d8f",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

function occurrence(
  id: string,
  title: string,
  start: string,
  end: string,
  endExclusive: string,
  allDay = false,
): CalendarOccurrence {
  return {
    event_id: id,
    event_version: 1,
    original_occurrence_key: `${id}:original`,
    original_start_local: start,
    display_start: start,
    display_end: end,
    display_start_date: start.slice(0, 10),
    display_end_date_exclusive: endExclusive,
    timezone: "Europe/Berlin",
    all_day: allDay,
    title,
    scope: "selected",
    status: "confirmed",
    busy_mode: "busy",
    color: "#2a9d8f",
    tags: [],
    participant_member_ids: ["child:1"],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    allowed_actions: ["view"],
  };
}

const overnight = occurrence(
  "overnight",
  "Night train",
  "2027-01-01T23:00",
  "2027-01-02T01:00",
  "2027-01-03",
);
const allDay = occurrence(
  "camp",
  "Winter camp",
  "2027-01-01",
  "2027-01-04",
  "2027-01-04",
  true,
);
const chore: CalendarLayerItem = {
  id: "chore:1",
  layer: "chores",
  date: "2027-01-02",
  end_date_exclusive: "2027-01-03",
  title: "Feed the rabbit",
  member_ids: ["child:1"],
  status: "assigned",
  informational: true,
};

function renderBoard(
  props: Partial<React.ComponentProps<typeof CalendarBoard>> = {},
  liveClock = false,
) {
  const onSelectOccurrence = vi.fn();
  const onSelectDate = vi.fn();
  const boardProps: React.ComponentProps<typeof CalendarBoard> = {
    anchor: "2027-01-02",
    mode: "today",
    weekStart: "SU",
    timeFormat: "12h",
    timezone: "Europe/Berlin",
    today: "2027-01-02",
    occurrences: [overnight, allDay],
    layerItems: [chore],
    members,
    loading: false,
    onSelectOccurrence,
    onSelectDate,
    ...props,
  };
  render(
    <MemoryRouter>
      {liveClock ? (
        <LiveBoard {...boardProps} />
      ) : (
        <CalendarBoard {...boardProps} />
      )}
    </MemoryRouter>,
  );
  return { onSelectOccurrence, onSelectDate };
}

function LiveBoard(props: React.ComponentProps<typeof CalendarBoard>) {
  const { now } = useHouseholdCalendarClock(props.timezone ?? null);
  return <CalendarBoard {...props} now={now} />;
}

describe("CalendarBoard", () => {
  afterEach(() => vi.useRealTimers());

  it("renders all-day, chronological continuation, and collapsible tasks without stretching cards", () => {
    renderBoard();
    expect(
      screen.getByRole("region", { name: "All-day plans" }),
    ).toHaveTextContent("Winter camp");
    expect(
      screen.getByRole("region", { name: "Day timeline" }),
    ).toHaveTextContent("Continues · ends 1:00 am");
    const tasks = screen.getByRole("group", { name: "Tasks" });
    expect(within(tasks).getByText("Feed the rabbit")).toBeVisible();
    fireEvent.click(within(tasks).getByRole("button", { name: /Tasks/ }));
    expect(within(tasks).queryByText("Feed the rabbit")).toBeNull();
  });

  it("opens the canonical occurrence once from a continuation day", () => {
    const { onSelectOccurrence } = renderBoard();
    fireEvent.click(screen.getByRole("button", { name: /Open Night train/ }));
    expect(onSelectOccurrence).toHaveBeenCalledOnce();
    expect(onSelectOccurrence).toHaveBeenCalledWith(overnight);
  });

  it("keeps conflict state visible on a continuation card", () => {
    renderBoard({ occurrences: [{ ...overnight, has_conflict: true }] });
    const card = screen.getByRole("button", { name: /Open Night train/ });
    expect(card).toHaveClass("calendar-event--conflict", "is-continuation");
    expect(card).toHaveTextContent("Conflict");
  });

  it("keeps agenda occurrences canonical and clips carry-in to the first visible day", () => {
    renderBoard({
      mode: "agenda",
      anchor: "2027-01-02",
      occurrences: [overnight, { ...overnight }],
      layerItems: [],
    });
    expect(
      screen.getAllByRole("button", { name: /Open Night train/ }),
    ).toHaveLength(1);
    expect(
      screen.getByText(/Jan 1.*Jan 2|January 1.*January 2/i),
    ).toBeVisible();
  });

  it("preserves the 42-cell month contract and adds a readable selected-day preview", () => {
    renderBoard({ mode: "month" });
    const grid = screen.getByRole("grid", { name: "January 2027" });
    expect(within(grid).getAllByRole("gridcell")).toHaveLength(42);
    expect(
      screen.getByRole("region", { name: "Plans for Saturday, January 2" }),
    ).toHaveTextContent("Night train");
  });

  it("offers a timetable with actual overlap placement and participant comparison", () => {
    const overlapping = occurrence(
      "lesson",
      "Piano lesson",
      "2027-01-02T00:30",
      "2027-01-02T02:00",
      "2027-01-03",
    );
    renderBoard({ mode: "week", occurrences: [overnight, overlapping] });
    fireEvent.click(screen.getByRole("button", { name: "Timetable" }));
    const timetable = screen.getByRole("region", { name: "Week timetable" });
    expect(
      within(timetable).getByRole("button", {
        name: /Open Night train, Continues/,
      }),
    ).toHaveStyle({ "--calendar-overlap-count": "2" });

    fireEvent.click(screen.getByRole("button", { name: "Compare people" }));
    expect(
      screen.getByRole("region", { name: "People comparison" }),
    ).toHaveTextContent("Jo");
  });

  it("keeps short overlapping and back-to-back day events readable without vertical collisions", () => {
    const first = occurrence(
      "first-short",
      "First complete short title",
      "2027-01-02T09:00",
      "2027-01-02T09:30",
      "2027-01-03",
    );
    const overlapping = {
      ...occurrence(
        "overlapping-short",
        "Overlapping complete short title",
        "2027-01-02T09:00",
        "2027-01-02T09:30",
        "2027-01-03",
      ),
      has_conflict: true,
    };
    const following = occurrence(
      "following-short",
      "Following complete short title",
      "2027-01-02T09:30",
      "2027-01-02T10:00",
      "2027-01-03",
    );
    renderBoard({ occurrences: [first, overlapping, following] });

    const firstCard = screen.getByRole("button", {
      name: /Open First complete short title/,
    });
    const overlappingCard = screen.getByRole("button", {
      name: /Open Overlapping complete short title/,
    });
    const followingCard = screen.getByRole("button", {
      name: /Open Following complete short title/,
    });
    for (const card of [firstCard, overlappingCard, followingCard]) {
      expect(card).toHaveClass("calendar-timeline__event", "is-short");
      expect(within(card).getByText(/complete short title$/)).toBeVisible();
      expect(within(card).getByText(/am–/)).toBeVisible();
      expect(Number.parseFloat(card.style.height)).toBeGreaterThanOrEqual(44);
    }
    expect(firstCard).toHaveStyle({ "--calendar-overlap-count": "2" });
    expect(overlappingCard).toHaveStyle({ "--calendar-overlap-count": "2" });
    expect(overlappingCard).toHaveClass("calendar-event--conflict");
    expect(overlappingCard).toHaveTextContent("Conflict");
    expect(
      Number.parseFloat(overlappingCard.style.height),
    ).toBeGreaterThanOrEqual(58);
    expect(firstCard).not.toHaveClass("calendar-event--conflict");
    expect(followingCard).not.toHaveClass("calendar-event--conflict");
    expect(
      Number.parseFloat(firstCard.style.top) +
        Number.parseFloat(firstCard.style.height),
    ).toBeLessThanOrEqual(Number.parseFloat(followingCard.style.top));
  });

  it("uses the same readable short-event density in the compact week timetable", () => {
    const first = occurrence(
      "week-first-short",
      "Week first complete title",
      "2027-01-02T09:00",
      "2027-01-02T09:30",
      "2027-01-03",
    );
    const following = occurrence(
      "week-following-short",
      "Week following complete title",
      "2027-01-02T09:30",
      "2027-01-02T10:00",
      "2027-01-03",
    );
    renderBoard({ mode: "week", occurrences: [first, following] });
    fireEvent.click(screen.getByRole("button", { name: "Timetable" }));

    const timetable = screen.getByRole("region", { name: "Week timetable" });
    const firstCard = within(timetable).getByRole("button", {
      name: /Open Week first complete title/,
    });
    const followingCard = within(timetable).getByRole("button", {
      name: /Open Week following complete title/,
    });
    expect(firstCard).toHaveClass("is-short", "is-compact");
    expect(followingCard).toHaveClass("is-short", "is-compact");
    expect(
      Number.parseFloat(firstCard.style.top) +
        Number.parseFloat(firstCard.style.height),
    ).toBeLessThanOrEqual(Number.parseFloat(followingCard.style.top));
  });

  it("updates household-zone Now and Next without reloading calendar data", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T23:30:00Z"));
    const breakfast = occurrence(
      "breakfast",
      "Early breakfast",
      "2027-01-02T01:30",
      "2027-01-02T02:00",
      "2027-01-03",
    );
    renderBoard({ occurrences: [overnight, breakfast], layerItems: [] }, true);

    expect(screen.getByRole("status")).toHaveTextContent("Now · Night train");
    await act(async () => vi.advanceTimersByTimeAsync(50 * 60_000));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Next · Early breakfast at 1:30 am",
    );
  });
});
