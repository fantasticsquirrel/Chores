import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { apiClient } from "../../../api/client";
import { CalendarDashboardCard } from "./CalendarDashboardCard";

describe("Calendar dashboard without Chores", () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it("loads Calendar endpoints only and opens the exact occurrence", async () => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({ members: [], timezone: "UTC", default_member_id: "self" });
    jest.spyOn(apiClient, "calendarRequests").mockResolvedValue({ items: [], next_cursor: null });
    jest.spyOn(apiClient, "calendarRange").mockResolvedValue({
      occurrences: [{
        event_id: "event-1", event_version: 1, original_occurrence_key: "key-1", original_start_local: "2026-12-18T16:00",
        display_start: "2026-12-18T16:00", display_end: "2026-12-18T17:00", display_start_date: "2026-12-18", display_end_date_exclusive: "2026-12-19",
        timezone: "UTC", all_day: false, title: "Winter walk", scope: "family", status: "confirmed", busy_mode: "busy", tags: [],
        participant_member_ids: [], viewer_member_ids: [], driver_member_ids: [], has_conflict: false, source_kinds: ["event"], allowed_actions: ["view"],
      }],
      source_summaries: [], coverage: { start: "2026-12-18", end: "2027-01-01", timezone: "UTC", complete: true }, next_cursor: null,
    });
    const open = jest.fn();
    render(<CalendarDashboardCard onOpenCalendar={open} />);

    fireEvent.press(await screen.findByRole("button", { name: "Open Winter walk" }));
    expect(open).toHaveBeenCalledWith({ date: "2026-12-18", eventId: "event-1", originalOccurrenceKey: "key-1" });
  });
});
