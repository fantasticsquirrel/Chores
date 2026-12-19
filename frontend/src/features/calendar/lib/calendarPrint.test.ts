import type {
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";

import {
  assertCalendarPrintConsent,
  buildCalendarPrintDocument,
} from "./calendarPrint";

const baseFilter: CalendarFilter = {
  member_ids: ["parent:1"],
  member_match: "any",
  include_visible_to: false,
  layers: ["events"],
  scopes: [],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
};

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
    accent: "#aa7788",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "child:3",
    kind: "child",
    display_name: "Morgan",
    accent: "#7788aa",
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
  changes: Partial<CalendarOccurrence> = {},
): CalendarOccurrence {
  return {
    event_id: id,
    event_version: 1,
    original_occurrence_key: `${id}:2026-12-18T10:00`,
    original_start_local: "2026-12-18T10:00",
    display_start: "2026-12-18T10:00",
    display_end: "2026-12-18T11:00",
    display_start_date: "2026-12-18",
    display_end_date_exclusive: "2026-12-19",
    timezone: "Europe/Berlin",
    all_day: false,
    title,
    scope: "personal",
    status: "confirmed",
    busy_mode: "busy",
    tags: [],
    participant_member_ids: ["parent:1"],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    allowed_actions: ["view"],
    ...changes,
  };
}

describe("calendar print document", () => {
  it("keeps a parent copy event-only, deduplicated, and limited to the selected legend", () => {
    const safe = occurrence("event-1", "Safe title") as CalendarOccurrence & {
      address: string;
      private_notes: string;
    };
    safe.address = "Private street";
    safe.private_notes = "Private note";
    const document = buildCalendarPrintDocument({
      accountKey: "1:1",
      actorMemberId: "parent:1",
      actorRole: "PARENT",
      filter: baseFilter,
      members,
      occurrences: [
        safe,
        safe,
        occurrence("attendance-1", "Attendance secret", {
          source_kinds: ["attendance"],
        }),
        occurrence("cancelled-1", "Cancelled plan", { status: "cancelled" }),
      ],
      range: { start: "2026-12-18", end: "2026-12-19" },
      timeFormat: "12h",
      timezone: "Europe/Berlin",
    });

    expect(document.heading).toBe("Family calendar");
    expect(document.legend).toEqual(["Alex"]);
    expect(document.days).toHaveLength(1);
    expect(document.days[0]?.items).toEqual([
      { time: "10:00 am–11:00 am", title: "Safe title" },
    ]);
    expect(JSON.stringify(document)).not.toMatch(
      /Morgan|Attendance secret|Cancelled plan|Private street|Private note/,
    );
  });

  it("limits a child copy to the signed-in child's own personal plans", () => {
    const childMembers = members.map((member) => ({
      ...member,
      is_self: member.id === "child:2",
    }));
    const document = buildCalendarPrintDocument({
      accountKey: "1:2",
      actorMemberId: "child:2",
      actorRole: "CHILD",
      filter: { ...baseFilter, member_ids: [], scopes: [] },
      members: childMembers,
      occurrences: [
        occurrence("mine", "My personal plan", {
          participant_member_ids: ["child:2"],
        }),
        occurrence("sibling", "Morgan's private plan", {
          participant_member_ids: ["child:3"],
        }),
        occurrence("family", "Family title", {
          scope: "family",
          participant_member_ids: ["child:2", "child:3"],
        }),
        occurrence("selected", "Selected title", {
          scope: "selected",
          participant_member_ids: ["child:2"],
        }),
      ],
      range: { start: "2026-12-18", end: "2026-12-19" },
      timeFormat: "24h",
      timezone: "Europe/Berlin",
    });

    expect(document.heading).toBe("My calendar");
    expect(document.legend).toEqual(["Sam"]);
    expect(document.days[0]?.items).toEqual([
      { time: "10:00–11:00", title: "My personal plan" },
    ]);
    expect(JSON.stringify(document)).not.toMatch(
      /Alex|Morgan|Family title|Selected title/,
    );
  });

  it("rejects a child filter that explicitly selects another member", () => {
    expect(() =>
      buildCalendarPrintDocument({
        accountKey: "1:2",
        actorMemberId: "child:2",
        actorRole: "CHILD",
        filter: { ...baseFilter, member_ids: ["child:3"] },
        members: members.map((member) => ({
          ...member,
          is_self: member.id === "child:2",
        })),
        occurrences: [],
        range: { start: "2026-12-18", end: "2026-12-19" },
        timeFormat: "12h",
        timezone: "Europe/Berlin",
      }),
    ).toThrow(/only your own personal/i);
  });

  it("paginates a long day instead of clipping it", () => {
    const document = buildCalendarPrintDocument({
      accountKey: "1:1",
      actorMemberId: "parent:1",
      actorRole: "PARENT_ADMIN",
      filter: baseFilter,
      members,
      occurrences: Array.from({ length: 13 }, (_, index) =>
        occurrence(`event-${index}`, `Plan ${String(index + 1)}`),
      ),
      range: { start: "2026-12-18", end: "2026-12-19" },
      timeFormat: "12h",
      timezone: "Europe/Berlin",
    });

    expect(document.days.map(({ items }) => items.length)).toEqual([12, 1]);
    expect(document.days[1]?.continued).toBe(true);
  });

  it("requires consent for the exact child identity and manager authority for parents", () => {
    expect(() =>
      assertCalendarPrintConsent(
        {
          can_manage: false,
          items: [
            {
              member_id: "child:3",
              display_name: "Morgan",
              allowed: true,
              version: 1,
            },
          ],
        },
        { actorMemberId: "child:2", actorRole: "CHILD" },
      ),
    ).toThrow(/this account/i);
    expect(() =>
      assertCalendarPrintConsent(
        {
          actor_member_id: "parent:1",
          can_manage: false,
          items: [],
        },
        { actorMemberId: "parent:1", actorRole: "PARENT" },
      ),
    ).toThrow(/management access/i);
  });

  it("requires the fresh parent consent response to belong to the preview owner", () => {
    expect(() =>
      assertCalendarPrintConsent(
        {
          actor_member_id: "parent:2",
          can_manage: true,
          items: [],
        },
        { actorMemberId: "parent:1", actorRole: "PARENT" },
      ),
    ).toThrow(/account changed/i);
    expect(() =>
      assertCalendarPrintConsent(
        { can_manage: true, items: [] },
        { actorMemberId: "parent:1", actorRole: "PARENT_ADMIN" },
      ),
    ).toThrow(/account changed/i);
    expect(() =>
      assertCalendarPrintConsent(
        {
          actor_member_id: "parent:1",
          can_manage: true,
          items: [],
        },
        { actorMemberId: "parent:1", actorRole: "PARENT" },
      ),
    ).not.toThrow();
  });
});
