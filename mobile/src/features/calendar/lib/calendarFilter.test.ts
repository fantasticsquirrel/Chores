import type { CalendarFilter, CalendarMember } from "@family-manager/family-api/models/calendar";
import { describe, expect, it } from "vitest";

import { reconcileCalendarFilterMembers } from "./calendarFilter";

const filter: CalendarFilter = {
  member_ids: ["child-a", "child-removed"],
  member_match: "only",
  include_visible_to: false,
  layers: ["events"],
  scopes: [],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
};

const members: CalendarMember[] = [{
  id: "child-a",
  kind: "child",
  display_name: "Available",
  accent: "#456789",
  active_from: null,
  active_until: null,
  is_self: false,
  can_view: true,
  can_schedule: true,
}];

describe("reconcileCalendarFilterMembers", () => {
  it("preserves the full selection and blocks when any member is unavailable", () => {
    expect(reconcileCalendarFilterMembers(filter, members)).toEqual({
      filter,
      blocked: true,
      missingMemberCount: 1,
    });
  });

  it("allows an explicit reset to everyone", () => {
    expect(reconcileCalendarFilterMembers({ ...filter, member_ids: [] }, members)).toMatchObject({
      blocked: false,
      missingMemberCount: 0,
    });
  });
});
