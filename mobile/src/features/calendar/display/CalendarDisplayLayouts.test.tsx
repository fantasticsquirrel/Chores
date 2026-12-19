import { describe, expect, it } from "@jest/globals";
import { render, screen, within } from "@testing-library/react-native";

import {
  CalendarDisplayLayouts,
  type CalendarDisplayLayoutItem,
} from "./CalendarDisplayLayouts";

const baseProps = {
  anchorDate: "2026-12-18",
  choreCounts: [] as { date: string; count: number }[],
  fontScale: "normal" as const,
  now: new Date("2026-12-18T09:30:00Z"),
  orientation: "landscape" as const,
  reducedMotion: true,
  theme: "day" as const,
  timezone: "Europe/Berlin",
};

function item(
  input: Partial<CalendarDisplayLayoutItem> &
    Pick<CalendarDisplayLayoutItem, "id" | "start" | "end" | "title">,
): CalendarDisplayLayoutItem {
  return { accents: [], allDay: false, kind: "event", ...input };
}

describe("CalendarDisplayLayouts", () => {
  it("renders a live Today hierarchy with current and next plans but no finished timed plans", () => {
    render(
      <CalendarDisplayLayouts
        {...baseProps}
        choreCounts={[{ date: "2026-12-18", count: 3 }]}
        items={[
          item({
            id: "finished",
            start: "2026-12-18T08:00",
            end: "2026-12-18T09:00",
            title: "Breakfast",
          }),
          item({
            id: "now",
            start: "2026-12-18T10:00",
            end: "2026-12-18T11:00",
            title: "Library club",
          }),
          item({
            id: "next",
            start: "2026-12-18T12:00",
            end: "2026-12-18T13:00",
            title: "Lunch together",
          }),
        ]}
        preset="today"
      />,
    );

    expect(screen.getByLabelText("Today calendar")).toBeTruthy();
    expect(screen.getByText("10:30")).toBeTruthy();
    expect(screen.getByText("Now · Library club")).toBeTruthy();
    expect(
      screen.getByText("Next · 12:00–13:00 · Lunch together"),
    ).toBeTruthy();
    expect(screen.getByText("3 chores today")).toBeTruthy();
    expect(screen.queryByText("Breakfast")).toBeNull();
  });

  it("renders seven real week days and carries all-day and overnight plans across covered dates", () => {
    render(
      <CalendarDisplayLayouts
        {...baseProps}
        items={[
          item({
            allDay: true,
            id: "camp",
            start: "2026-12-15",
            end: "2026-12-17",
            title: "Camp",
          }),
          item({
            id: "overnight",
            start: "2026-12-16T23:00",
            end: "2026-12-17T01:00",
            title: "Night train",
          }),
        ]}
        preset="week"
      />,
    );

    expect(screen.getByLabelText("Week calendar")).toBeTruthy();
    for (const date of ["14", "15", "16", "17", "18", "19", "20"])
      expect(screen.getByText(date)).toBeTruthy();
    expect(screen.getAllByLabelText(/^Camp,/)).toHaveLength(2);
    expect(screen.getAllByLabelText(/^Night train,/)).toHaveLength(2);
    expect(
      screen.getByTestId("week-day-2026-12-17").props.children,
    ).toBeTruthy();
  });

  it("uses rolling seven-day coverage only when the paired display requests it", () => {
    const { rerender } = render(
      <CalendarDisplayLayouts
        {...baseProps}
        anchorDate="2026-12-29"
        items={[]}
        preset="week"
        weekStart="MO"
      />,
    );

    expect(screen.getByTestId("week-day-2026-12-28")).toBeTruthy();
    expect(screen.getByTestId("week-day-2027-01-03")).toBeTruthy();

    rerender(
      <CalendarDisplayLayouts
        {...baseProps}
        anchorDate="2026-12-29"
        items={[]}
        preset="week"
        rollingWeek
        weekStart="MO"
      />,
    );

    expect(screen.queryByTestId("week-day-2026-12-28")).toBeNull();
    expect(screen.getByTestId("week-day-2026-12-29")).toBeTruthy();
    expect(screen.getByTestId("week-day-2027-01-04")).toBeTruthy();
  });

  it("renders a date-aligned 42-cell month with blanks, today, chore-only counts, and rotating overflow", () => {
    const items = [
      item({
        id: "one",
        start: "2026-12-18T09:00",
        end: "2026-12-18T10:00",
        title: "First plan",
      }),
      item({
        id: "two",
        start: "2026-12-18T11:00",
        end: "2026-12-18T12:00",
        title: "Second plan",
      }),
      item({
        id: "three",
        start: "2026-12-18T13:00",
        end: "2026-12-18T14:00",
        title: "Third plan",
      }),
    ];
    const { rerender } = render(
      <CalendarDisplayLayouts
        {...baseProps}
        choreCounts={[{ date: "2026-12-22", count: 4 }]}
        items={items}
        now={new Date("2026-12-18T09:30:00Z")}
        preset="month"
        reducedMotion={false}
      />,
    );

    expect(screen.getByLabelText("Month calendar")).toBeTruthy();
    expect(screen.getAllByLabelText(/Calendar day/)).toHaveLength(42);
    expect(
      screen.getByTestId("month-cell-2026-11-30").props.accessibilityLabel,
    ).toContain("blank");
    expect(
      screen.getByTestId("month-cell-2026-12-18").props.accessibilityState,
    ).toEqual({ selected: true });
    expect(
      within(screen.getByTestId("month-cell-2026-12-22")).getByText("4 chores"),
    ).toBeTruthy();
    expect(screen.getByText("+2 more")).toBeTruthy();
    const firstVisible = items.find((entry) =>
      screen.queryByText(entry.title),
    )?.title;

    rerender(
      <CalendarDisplayLayouts
        {...baseProps}
        choreCounts={[{ date: "2026-12-22", count: 4 }]}
        items={items}
        now={new Date("2026-12-18T09:30:10Z")}
        preset="month"
        reducedMotion={false}
      />,
    );
    const secondVisible = items.find((entry) =>
      screen.queryByText(entry.title),
    )?.title;
    expect(secondVisible).not.toBe(firstVisible);
  });
});
