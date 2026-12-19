import { describe, expect, it } from "vitest";
import type { CalendarMember } from "@family-manager/family-api/models";

import {
  draftFromEvent,
  draftFromSeed,
  audienceSummary,
  eventWriteFromDraft,
  validateDraft,
} from "./editorState";
import { eventChangesFromDraft } from "./editorChanges";
import type { CalendarEvent } from "@family-manager/family-api/models";

const members: CalendarMember[] = [
  {
    id: "child-1",
    kind: "child",
    display_name: "Sam",
    accent: "#123456",
    active_from: null,
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  },
];

describe("calendar editor payload", () => {
  const redactedEvent = (): CalendarEvent => ({
    id: "event-1",
    version: 3,
    created_by_member_id: "parent-2",
    organizer_member_id: "parent-2",
    scope: "selected",
    title: "Shared plan",
    tags: [],
    status: "confirmed",
    busy_mode: "busy",
    time: {
      all_day: false,
      start: "2026-12-19T15:00",
      end: "2026-12-19T16:00",
      timezone: "Europe/Berlin",
    },
    recurrence: null,
    viewers: [{ member_id: "child-1" }],
    participants: [],
    guests: [],
    transport_legs: [],
    resource_reservations: [],
    screen_publication: { mode: "hidden" },
    source_links: [],
    deleted_at: null,
    recoverable_until: null,
    allowed_actions: ["view", "update"],
  });

  it("opens a realistically redacted event without inventing private values", () => {
    const draft = draftFromEvent(redactedEvent());

    expect(draft.reminderRules).toEqual([]);
    expect(draft.privateFieldsAvailable).toBe(false);
  });

  it("omits redacted private and untouched linked fields from non-creator changes", () => {
    const original = redactedEvent();
    const draft = { ...draftFromEvent(original), title: "Updated shared plan" };

    expect(eventChangesFromDraft(draft, original, "child-1")).toEqual({
      title: "Updated shared plan",
    });
  });

  it("keeps creator-authorized private removals explicit", () => {
    const original: CalendarEvent = {
      ...redactedEvent(),
      created_by_member_id: "child-1",
      private_notes: "Remember this",
      directions_url: "https://example.test/map",
      meeting_url: "https://example.test/meet",
      reminder_rules: [
        { kind: "offset", amount: 10, unit: "minutes", channels: ["in_app"] },
      ],
    };
    const draft = {
      ...draftFromEvent(original),
      privateNotes: "",
      directionsUrl: "",
      meetingUrl: "",
      reminderRules: [],
    };

    expect(eventChangesFromDraft(draft, original, "child-1")).toMatchObject({
      private_notes: null,
      directions_url: null,
      meeting_url: null,
      reminder_rules: [],
    });
  });

  it("defaults a child seed to a personal, one-hour local event", () => {
    const draft = draftFromSeed(
      { date: "2026-03-08", startLocal: "2026-03-08T09:30" },
      "America/Chicago",
      members,
    );
    expect(draft).toMatchObject({
      scope: "personal",
      start: "2026-03-08T09:30",
      end: "2026-03-08T10:30",
      viewerMemberIds: ["child-1"],
      participants: [{ memberId: "child-1", role: "required" }],
    });
  });

  it("describes personal visibility accurately for children and parents", () => {
    const childDraft = draftFromSeed(
      { date: "2026-12-19" },
      "Europe/Berlin",
      members,
    );
    expect(audienceSummary(childDraft, members)).toBe(
      "You and your parents can see it. Private notes stay private.",
    );

    const parentMembers = members.map((member) => ({
      ...member,
      kind: "parent" as const,
    }));
    expect(audienceSummary(childDraft, parentMembers)).toBe(
      "Only you can see it. Private notes stay private.",
    );

    const supervisingMembers = [
      { ...parentMembers[0], id: "parent-1", is_self: true },
      { ...members[0], is_self: false },
    ];
    expect(audienceSummary(childDraft, supervisingMembers, "child-1")).toBe(
      "The child and their parents can see it. Private notes stay private.",
    );
    expect(
      audienceSummary(childDraft, supervisingMembers, "missing-creator"),
    ).toBe("This is a personal plan. Private notes stay private.");
  });

  it("preserves the exclusive all-day end and separates viewers from participants", () => {
    const draft = draftFromSeed(
      { date: "2026-12-19", allDay: true, memberIds: ["child-1"] },
      "Europe/Berlin",
      members,
    );
    draft.title = "Field trip";
    draft.scope = "selected";
    draft.viewerMemberIds = ["child-1", "parent-1"];
    const write = eventWriteFromDraft(draft);
    expect(write.time).toEqual({
      all_day: true,
      start: "2026-12-19",
      end: "2026-12-20",
      timezone: "Europe/Berlin",
    });
    expect(write.viewer_member_ids).toEqual(["child-1", "parent-1"]);
    expect(write.participants).toEqual([
      { member_id: "child-1", role: "required" },
    ]);
  });

  it("rejects unsafe links and a school student who is not a participant", () => {
    const draft = draftFromSeed(
      { date: "2026-12-19", memberIds: ["child-1"] },
      "Europe/Berlin",
      members,
    );
    draft.title = "Study group";
    draft.directionsUrl = "javascript:alert(1)";
    draft.schoolEnabled = true;
    draft.schoolStudentMemberIds = ["child-2"];
    const result = validateDraft(draft);
    expect(result.valid).toBe(false);
    expect(result.fieldErrors).toMatchObject({
      directionsUrl: "Use a full http:// or https:// link.",
      school: "Each student must also be an event participant.",
    });
  });

  it("keeps resource bookings aligned with the current event time", () => {
    const draft = draftFromSeed(
      {
        date: "2026-12-19",
        startLocal: "2026-12-19T15:00",
        memberIds: ["child-1"],
      },
      "Europe/Berlin",
      members,
    );
    draft.title = "Workshop";
    draft.resourceReservations = [
      {
        resource_id: "room-1",
        start: "2026-12-19T15:00",
        end: "2026-12-19T16:00",
        timezone: "Europe/Berlin",
      },
    ];
    draft.start = "2026-12-19T17:15";
    draft.end = "2026-12-19T18:45";

    expect(eventWriteFromDraft(draft).resource_reservations).toEqual([
      {
        resource_id: "room-1",
        start: "2026-12-19T17:15",
        end: "2026-12-19T18:45",
        timezone: "Europe/Berlin",
      },
    ]);
  });
});
