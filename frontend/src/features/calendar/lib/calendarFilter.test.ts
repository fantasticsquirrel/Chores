import type {
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";

import {
  DEFAULT_CALENDAR_FILTER,
  buildRangeQuery,
  countActiveCalendarFilters,
  reconcileCalendarFilterMembers,
} from "./calendarFilter";

const members: CalendarMember[] = [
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
  {
    id: "child:2",
    kind: "child",
    display_name: "Sam",
    accent: "#d79572",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

describe("calendar filter helpers", () => {
  it("keeps every selected member and blocks when any selection is unavailable", () => {
    const filter: CalendarFilter = {
      ...DEFAULT_CALENDAR_FILTER,
      member_ids: ["child:2", "child:missing"],
      member_match: "together",
    };
    expect(reconcileCalendarFilterMembers(filter, members)).toEqual({
      filter,
      missing_member_ids: ["child:missing"],
      intentionally_empty: true,
    });
  });

  it("serializes visible filters for the shared range method", () => {
    const filter: CalendarFilter = {
      ...DEFAULT_CALENDAR_FILTER,
      member_ids: ["parent:1", "child:2"],
      member_match: "together",
      include_visible_to: true,
      layers: ["events", "attendance"],
      tags: ["school"],
    };
    expect(
      buildRangeQuery("2026-12-14", "2026-12-21", "Europe/Berlin", filter),
    ).toEqual({
      start: "2026-12-14",
      end: "2026-12-21",
      timezone: "Europe/Berlin",
      filter,
    });
    expect(countActiveCalendarFilters(filter)).toBe(5);
  });

  it("defaults to events only and no hidden visibility expansion", () => {
    expect(DEFAULT_CALENDAR_FILTER).toMatchObject({
      member_ids: [],
      member_match: "any",
      include_visible_to: false,
      layers: ["events"],
      homeschool_only: false,
      show_completed_chores: false,
    });
  });
});

void ({} as CalendarOccurrence);
