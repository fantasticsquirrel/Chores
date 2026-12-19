import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

jest.mock("expo-keep-awake", () => ({ useKeepAwake: jest.fn() }));

import { CalendarFocusView } from "./CalendarFocusView";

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
  participant_member_ids: ["child-a"],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event" as const],
  allowed_actions: ["view" as const],
};

describe("CalendarFocusView", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("uses the full-screen display layouts and requests fresh coverage for each preset", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T09:30:00Z"));
    const onPresetChange = jest.fn();
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockReturnValue(new Promise(() => undefined));
    render(
      <CalendarFocusView
        active
        anchor="2026-12-18"
        layerItems={[]}
        loading={false}
        occurrences={[occurrence]}
        now={new Date("2026-12-18T09:30:00Z")}
        onClose={jest.fn()}
        onPresetChange={onPresetChange}
        onSnapToToday={jest.fn()}
        preset="today"
        timeFormat="12h"
        timezone="Europe/Berlin"
        visible
        weekStart="MO"
      />,
    );

    expect(screen.getByText("Personal signed-in view")).toBeTruthy();
    expect(screen.getByLabelText("Today calendar")).toBeTruthy();
    expect(screen.getByText("10:30 AM")).toBeTruthy();
    expect(screen.getByText("10:00 AM–11:00 AM")).toBeTruthy();
    expect(screen.getByText("Now · Library club")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Week" }));
    expect(onPresetChange).toHaveBeenCalledWith("week");
  });

  it("does not render stale plans while the requested focus range is loading", () => {
    render(
      <CalendarFocusView
        active
        anchor="2026-12-18"
        layerItems={[]}
        loading
        occurrences={[occurrence]}
        now={new Date("2026-12-18T09:30:00Z")}
        onClose={jest.fn()}
        onPresetChange={jest.fn()}
        onSnapToToday={jest.fn()}
        preset="month"
        timeFormat="24h"
        timezone="Europe/Berlin"
        visible
        weekStart="MO"
      />,
    );

    expect(screen.getByText("Loading this calendar range…")).toBeTruthy();
    expect(screen.queryByText("Library club")).toBeNull();
    expect(screen.queryByLabelText("Month calendar")).toBeNull();
  });
});
