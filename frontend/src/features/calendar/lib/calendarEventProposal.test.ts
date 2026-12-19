import type { CalendarMember } from "@family-manager/family-api";

import {
  buildCalendarEventProposal,
  initialCalendarEventProposal,
} from "./calendarEventProposal";

const roster: CalendarMember[] = [
  {
    id: "self",
    kind: "child",
    display_name: "Sam",
    accent: "#123456",
    active_from: "2026-01-01",
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "parent",
    kind: "parent",
    display_name: "Alex",
    accent: "#654321",
    active_from: "2026-01-01",
    active_until: null,
    is_self: false,
    can_view: false,
    can_schedule: false,
  },
  {
    id: "inactive",
    kind: "child",
    display_name: "Former member",
    accent: "#abcdef",
    active_from: "2026-01-01",
    active_until: "2026-06-01",
    is_self: false,
    can_view: false,
    can_schedule: false,
  },
];

describe("calendar event proposal payload", () => {
  it("uses exactly the active scoped roster for Everyone without source or private event fields", () => {
    const result = buildCalendarEventProposal(
      {
        ...initialCalendarEventProposal("2027-01-02", "self"),
        title: " Family walk ",
        startTime: "09:15",
        durationMinutes: "45",
        requesterNote: "   ",
      },
      roster,
      "Europe/Berlin",
      new Date("2026-12-19T10:00:00Z"),
    );

    expect(result.errors).toBeNull();
    expect(result.input).toEqual({
      kind: "new_event",
      proposal: {
        title: "Family walk",
        time: {
          all_day: false,
          start: "2027-01-02T09:15",
          end: "2027-01-02T10:00",
          timezone: "Europe/Berlin",
          start_offset_choice: "earlier",
          end_offset_choice: "earlier",
        },
        requested_scope: "family",
        suggested_member_ids: ["self", "parent"],
        duration_minutes: 45,
        needs_ride: false,
        recurrence: null,
        private_fields_present: false,
      },
    });
    expect(result.input).not.toHaveProperty("source_event_id");
    expect(result.input).not.toHaveProperty("source_event_version");
  });

  it("rejects invalid or past local dates and never broadens a stale selected audience", () => {
    const invalidDate = buildCalendarEventProposal(
      {
        ...initialCalendarEventProposal("2027-02-30", "self"),
        title: "Invalid day",
      },
      roster,
      "Europe/Berlin",
      new Date("2026-12-19T10:00:00Z"),
    );
    expect(invalidDate.input).toBeNull();
    expect(invalidDate.errors).toMatchObject({
      date: "Choose a real calendar day.",
    });

    const staleSelection = buildCalendarEventProposal(
      {
        ...initialCalendarEventProposal("2026-12-19", "self"),
        title: "Stale people",
        startTime: "09:00",
        audience: "selected",
        selectedMemberIds: ["self", "missing-member"],
      },
      roster,
      "Europe/Berlin",
      new Date("2026-12-19T10:00:00Z"),
    );
    expect(staleSelection.input).toBeNull();
    expect(staleSelection.errors).toMatchObject({
      audience:
        "A selected person is no longer available. Review the people list.",
      date: "Choose a future day and time.",
    });
  });

  it("keeps explicit DST offset choices and rolls duration across midnight", () => {
    const result = buildCalendarEventProposal(
      {
        ...initialCalendarEventProposal("2027-10-31", "self"),
        title: "Late movie",
        startTime: "23:30",
        durationMinutes: "90",
        startOffsetChoice: "later",
        endOffsetChoice: "later",
      },
      roster,
      "Europe/Berlin",
      new Date("2026-12-19T10:00:00Z"),
    );

    expect(result.errors).toBeNull();
    expect(result.input?.proposal.time).toEqual({
      all_day: false,
      start: "2027-10-31T23:30",
      end: "2027-11-01T01:00",
      timezone: "Europe/Berlin",
      start_offset_choice: "later",
      end_offset_choice: "later",
    });
  });
});
