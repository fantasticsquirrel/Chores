import {
  calendarPageTitle,
  calendarRequestProposal,
  calendarRequestRecurrenceTarget,
  calendarVisiblePeriodLabel,
} from "./calendarPageHelpers";

import type {
  CalendarEvent,
  CalendarMember,
  CalendarOccurrence,
  EventWrite,
} from "@family-manager/family-api";

describe("calendar page headings", () => {
  it("names only the current week as This week", () => {
    expect(
      calendarPageTitle(false, "week", "2027-01-02", "2027-01-02", "SU"),
    ).toBe("This week");
    expect(
      calendarPageTitle(false, "week", "2027-01-16", "2027-01-02", "SU"),
    ).toBe("Week of January 10");
  });

  it("does not repeat a same-day date as a range", () => {
    expect(calendarVisiblePeriodLabel("2027-01-02", "2027-01-03")).toBe(
      "January 2, 2027",
    );
    expect(calendarVisiblePeriodLabel("2026-12-27", "2027-01-03")).toBe(
      "December 27, 2026–January 2, 2027",
    );
  });
});

const proposalMembers: CalendarMember[] = [
  {
    id: "child-self",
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
    id: "parent-alex",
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
    id: "former-member",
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

const proposalEvent: EventWrite = {
  title: "Practice",
  scope: "selected",
  time: {
    all_day: false,
    start: "2027-01-08T14:00",
    end: "2027-01-08T15:00",
    timezone: "Europe/Berlin",
  },
  viewer_member_ids: ["parent-alex"],
  participants: [{ member_id: "child-self", role: "required" }],
  guests: [],
  private_notes: "never propose this",
  directions_url: "https://private.example/directions",
  meeting_url: "https://private.example/meeting",
  tags: [],
  busy_mode: "busy",
  recurrence: null,
  transport_legs: [],
  resource_reservations: [],
  reminder_rules: [
    { kind: "offset", amount: 10, unit: "minutes", channels: ["in_app"] },
  ],
  screen_publication: { mode: "hidden" },
  source_links: [],
};

describe("calendar request payload boundaries", () => {
  it("uses the safe active roster for proposals without widening direct scheduling or exposing private fields", () => {
    expect(calendarRequestProposal(proposalEvent, proposalMembers)).toEqual({
      title: "Practice",
      time: proposalEvent.time,
      requested_scope: "selected",
      suggested_member_ids: ["child-self", "parent-alex"],
      duration_minutes: 60,
      public_description: undefined,
      needs_ride: false,
      recurrence: null,
      private_fields_present: true,
    });

    const proposal = calendarRequestProposal(proposalEvent, proposalMembers);
    expect(proposal).not.toHaveProperty("private_notes");
    expect(proposal).not.toHaveProperty("directions_url");
    expect(proposal).not.toHaveProperty("meeting_url");
    expect(proposal).not.toHaveProperty("reminder_rules");
    expect(JSON.stringify(proposal)).not.toContain("private.example");

    expect(
      calendarRequestProposal(
        { ...proposalEvent, scope: "family", viewer_member_ids: [] },
        proposalMembers,
      ).suggested_member_ids,
    ).toEqual(["child-self", "parent-alex"]);
  });

  it("reports no private fields for absent or whitespace-only private input", () => {
    const withoutPrivateInput = {
      ...proposalEvent,
      private_notes: "  ",
      directions_url: "\n",
      meeting_url: undefined,
    };

    expect(
      calendarRequestProposal(withoutPrivateInput, proposalMembers)
        .private_fields_present,
    ).toBe(false);
    expect(
      calendarRequestProposal(
        {
          ...withoutPrivateInput,
          private_notes: undefined,
          directions_url: undefined,
        },
        proposalMembers,
      ).private_fields_present,
    ).toBe(false);
  });

  it("keeps only a current server occurrence key and scope on recurring requests", () => {
    const event = {
      id: "event-1",
      version: 7,
      recurrence: { frequency: "weekly" },
    } as CalendarEvent;
    const occurrence = {
      event_id: "event-1",
      event_version: 7,
      original_occurrence_key: "2027-01-08T14:00",
    } as CalendarOccurrence;

    expect(
      calendarRequestRecurrenceTarget(event, occurrence, "occurrence"),
    ).toEqual({
      original_occurrence_key: "2027-01-08T14:00",
      recurrence_scope: "occurrence",
    });
    expect(
      calendarRequestRecurrenceTarget(
        event,
        { ...occurrence, event_version: 6 },
        "occurrence",
      ),
    ).toEqual({});
    expect(
      calendarRequestRecurrenceTarget(
        event,
        { ...occurrence, original_occurrence_key: "not-an-occurrence" },
        "following",
      ),
    ).toEqual({});
    expect(
      calendarRequestRecurrenceTarget(
        { ...event, recurrence: null } as CalendarEvent,
        occurrence,
        "occurrence",
      ),
    ).toEqual({});
  });
});
