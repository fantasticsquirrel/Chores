import type { CalendarOccurrence } from "@family-manager/family-api";
import { render, screen } from "@testing-library/react";

import { buildCalendarPrintDocument } from "../lib/calendarPrint";
import { CalendarPrintCopy } from "./CalendarPrintCopy";

const event: CalendarOccurrence = {
  event_id: "event-1",
  event_version: 1,
  original_occurrence_key: "key",
  original_start_local: "2026-12-18T10:00",
  display_start: "2026-12-18T10:00",
  display_end: "2026-12-18T11:00",
  display_start_date: "2026-12-18",
  display_end_date_exclusive: "2026-12-19",
  timezone: "Europe/Berlin",
  all_day: false,
  title: "Safe title",
  scope: "family",
  status: "confirmed",
  busy_mode: "busy",
  tags: [],
  participant_member_ids: ["parent:1"],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event"],
  allowed_actions: ["view"],
};

describe("CalendarPrintCopy", () => {
  it("prints event-only fields and a member legend while omitting unrelated layers", () => {
    const { container } = render(
      <CalendarPrintCopy
        document={buildCalendarPrintDocument({
          accountKey: "1:1",
          actorMemberId: "parent:1",
          actorRole: "PARENT",
          filter: {
            member_ids: ["parent:1"],
            member_match: "only",
            include_visible_to: false,
            layers: ["events", "attendance"],
            scopes: [],
            tags: [],
            statuses: [],
            busy_modes: [],
            homeschool_only: false,
            show_completed_chores: false,
          },
          members: [
            {
              id: "parent:1",
              kind: "parent",
              display_name: "Alex",
              accent: "#789788",
              active_from: null,
              active_until: null,
              is_self: true,
              can_view: true,
              can_schedule: true,
            },
          ],
          occurrences: [
            event,
            {
              ...event,
              event_id: "attendance-1",
              title: "Private attendance",
              source_kinds: ["attendance"],
            },
          ],
          range: { start: "2026-12-18", end: "2026-12-19" },
          timeFormat: "12h",
          timezone: "Europe/Berlin",
        })}
      />,
    );
    expect(screen.getByText("Safe title")).toBeInTheDocument();
    expect(screen.queryByText("Private attendance")).toBeNull();
    expect(screen.getByText("People: Alex")).toBeInTheDocument();
    expect(container.querySelector(".calendar-print-copy")).toBeVisible();
    expect(container.querySelector("[style*='display: none']")).toBeNull();
  });
});
