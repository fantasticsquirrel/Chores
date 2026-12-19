import { describe, expect, it } from "vitest";

import type {
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";

import {
  assertCalendarPrintConsent,
  buildCalendarPrintDocument,
  buildCalendarPrintHtml,
  calendarPrintSnapshotKey,
} from "./calendarPrint";

const filter: CalendarFilter = {
  member_ids: [],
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

const self: CalendarMember = {
  id: "member-self",
  kind: "child",
  display_name: "Mira & me",
  accent: "#9b7de5",
  active_from: null,
  active_until: null,
  is_self: true,
  can_view: true,
  can_schedule: true,
};

function occurrence(
  overrides: Partial<CalendarOccurrence> = {},
): CalendarOccurrence {
  return {
    event_id: "event-1",
    event_version: 3,
    original_occurrence_key: "2026-12-18T09:00",
    original_start_local: "2026-12-18T09:00",
    display_start: "2026-12-18T09:00",
    display_end: "2026-12-18T10:00",
    display_start_date: "2026-12-18",
    display_end_date_exclusive: "2026-12-19",
    timezone: "Europe/Berlin",
    all_day: false,
    title: "Library club",
    scope: "personal",
    status: "confirmed",
    busy_mode: "busy",
    tags: [],
    participant_member_ids: [self.id],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    allowed_actions: ["view"],
    ...overrides,
  };
}

const input = {
  actorMemberId: self.id,
  actorRole: "CHILD" as const,
  filter,
  members: [
    self,
    { ...self, id: "member-other", display_name: "Other person", is_self: false },
  ],
  occurrences: [occurrence()],
  range: { start: "2026-12-18", end: "2026-12-25" },
  timeFormat: "12h" as const,
  timezone: "Europe/Berlin",
};

describe("calendar native print document", () => {
  it("dedupes authorized events and describes each day of an all-day span", () => {
    const allDay = occurrence({
      event_id: "event-all-day",
      original_occurrence_key: "2026-12-19",
      original_start_local: "2026-12-19",
      display_start: "2026-12-19",
      display_end: "2026-12-22",
      display_start_date: "2026-12-19",
      display_end_date_exclusive: "2026-12-22",
      all_day: true,
      title: "Winter break",
    });
    const document = buildCalendarPrintDocument({
      ...input,
      occurrences: [occurrence(), occurrence(), allDay],
    });

    expect(document.legend).toEqual(["Mira & me"]);
    expect(document.days.flatMap(({ items }) => items)).toEqual([
      { title: "Library club", time: "9:00 AM–10:00 AM" },
      { title: "Winter break", time: "All day · starts" },
      { title: "Winter break", time: "All day · continues" },
      { title: "Winter break", time: "All day · ends" },
    ]);
  });

  it("keeps child copies to their personal event titles and own identity", () => {
    const document = buildCalendarPrintDocument({
      ...input,
      occurrences: [
        occurrence(),
        occurrence({ event_id: "family", scope: "family", title: "Family secret" }),
        occurrence({ event_id: "selected", scope: "selected", title: "Sibling plan" }),
        occurrence({ event_id: "attendance", title: "Attendance detail", source_kinds: ["attendance"] }),
        occurrence({ event_id: "cancelled", title: "Cancelled plan", status: "cancelled" }),
      ],
    });
    const html = buildCalendarPrintHtml(document);

    expect(html).toContain("Library club");
    expect(html).toContain("Mira &amp; me");
    expect(html).not.toContain("Family secret");
    expect(html).not.toContain("Sibling plan");
    expect(html).not.toContain("Other person");
    expect(html).not.toContain("Attendance detail");
    expect(html).not.toContain("Cancelled plan");
  });

  it("escapes every interpolated field and never emits unrelated occurrence data", () => {
    const unsafe = occurrence({
      title: '<script>alert("title")</script> & plan',
      timezone: 'Zone/<img src=x onerror="bad">',
    }) as CalendarOccurrence & {
      address: string;
      notes: string;
      url: string;
      financial_data: string;
    };
    unsafe.address = "Private address";
    unsafe.notes = "Private note";
    unsafe.url = "https://private.example.test";
    unsafe.financial_data = "$900";
    const document = buildCalendarPrintDocument({
      ...input,
      occurrences: [unsafe],
      timezone: "Europe/Berlin & beyond",
    });
    const html = buildCalendarPrintHtml(document);

    expect(html).toContain(
      "&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt; &amp; plan",
    );
    expect(html).toContain("Europe/Berlin &amp; beyond");
    expect(html).toContain(
      "Zone/&lt;img src=x onerror=&quot;bad&quot;&gt;",
    );
    expect(html).not.toMatch(/<script|<img|<a\b/i);
    expect(html).not.toContain("Private address");
    expect(html).not.toContain("Private note");
    expect(html).not.toContain("private.example");
    expect(html).not.toContain("$900");
    expect(html).not.toContain("event-1");
  });

  it("splits long days into repeated, page-broken day sections", () => {
    const occurrences = Array.from({ length: 25 }, (_, index) =>
      occurrence({
        event_id: `event-${index}`,
        original_occurrence_key: `2026-12-18T${String(index % 24).padStart(2, "0")}:00`,
        title: `Plan ${index + 1}`,
      }),
    );
    const html = buildCalendarPrintHtml(
      buildCalendarPrintDocument({ ...input, occurrences }),
    );

    expect(html.match(/December 18, 2026/g)).toHaveLength(3);
    expect(html.match(/\(continued\)/g)).toHaveLength(2);
    expect(html).toContain("break-before: page");
    expect(html).toContain("Plan 25");
  });

  it("requires exact current child consent and current parent management authority", () => {
    expect(() =>
      assertCalendarPrintConsent(
        { can_manage: false, items: [{ member_id: self.id, display_name: "Mira", allowed: true, version: 2 }] },
        { actorMemberId: self.id, actorRole: "CHILD" },
      ),
    ).not.toThrow();
    expect(() =>
      assertCalendarPrintConsent(
        { can_manage: true, items: [{ member_id: self.id, display_name: "Mira", allowed: true, version: 2 }] },
        { actorMemberId: self.id, actorRole: "CHILD" },
      ),
    ).toThrow("current child");
    expect(() =>
      assertCalendarPrintConsent(
        { can_manage: false, items: [{ member_id: "different", display_name: "Other", allowed: true, version: 2 }] },
        { actorMemberId: self.id, actorRole: "CHILD" },
      ),
    ).toThrow("current child");
    expect(() =>
      assertCalendarPrintConsent(
        { can_manage: false, items: [] },
        { actorMemberId: null, actorRole: "PARENT" },
      ),
    ).toThrow("management access");
  });

  it("rejects child filters that could widen beyond personal Calendar events", () => {
    expect(() =>
      buildCalendarPrintDocument({
        ...input,
        filter: { ...filter, layers: ["events", "chores"] },
      }),
    ).toThrow("only your own personal Calendar events");
    expect(() =>
      buildCalendarPrintDocument({
        ...input,
        filter: { ...filter, member_ids: ["member-other"] },
      }),
    ).toThrow("only your own personal Calendar events");
  });

  it("changes the authority key when visible content or its version changes", () => {
    const before = calendarPrintSnapshotKey(input);
    expect(
      calendarPrintSnapshotKey({
        ...input,
        occurrences: [occurrence({ event_version: 4 })],
      }),
    ).not.toBe(before);
    expect(
      calendarPrintSnapshotKey({
        ...input,
        occurrences: [occurrence({ title: "Changed title" })],
      }),
    ).not.toBe(before);
  });
});
