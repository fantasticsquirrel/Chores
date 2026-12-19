import { describe, expect, it } from "vitest";
import type {
  CalendarEvent,
  CalendarMember,
} from "@family-manager/family-api/models";

import { draftFromEvent, draftFromSeed } from "./editorState";
import { requestCreateInput } from "./editorSupport";

const self: CalendarMember = {
  id: "child-1",
  kind: "child",
  display_name: "Sam",
  accent: "#123456",
  active_from: null,
  active_until: null,
  is_self: true,
  can_view: true,
  can_schedule: true,
};

const sourceEvent: CalendarEvent = {
  id: "event-1",
  version: 7,
  created_by_member_id: "parent-1",
  organizer_member_id: "parent-1",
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
  recurrence: {
    frequency: "weekly",
    interval: 1,
    weekdays: ["SA"],
    month_days: [],
    months: [],
    end: { kind: "never" },
    nonexistent_time: "skip",
    ambiguous_time: "earlier",
    short_month: "skip",
    leap_day: "leap_years_only",
    excluded_dates: [],
    additional_dates: [],
  },
  viewers: [{ member_id: "child-1" }],
  participants: [],
  guests: [],
  transport_legs: [],
  resource_reservations: [],
  screen_publication: { mode: "hidden" },
  source_links: [],
  deleted_at: null,
  recoverable_until: null,
  allowed_actions: ["view", "request_change"],
};

describe("calendar request payload", () => {
  it("omits source-only fields for a new event while retaining recurrence", () => {
    const draft = draftFromSeed({ date: "2026-12-19" }, "Europe/Berlin", [
      self,
    ]);
    draft.title = "Weekly club";
    draft.recurrence = {
      frequency: "weekly",
      interval: 1,
      weekdays: ["SA"],
      month_days: [],
      months: [],
      end: { kind: "never" },
      nonexistent_time: "skip",
      ambiguous_time: "earlier",
      short_month: "skip",
      leap_day: "leap_years_only",
      excluded_dates: [],
      additional_dates: [],
    };

    const payload = requestCreateInput(
      "operation-1",
      "new_event",
      draft,
      self,
      null,
      { kind: "create", seed: { date: "2026-12-19" } },
    );

    expect(payload).not.toHaveProperty("source_event_id");
    expect(payload).not.toHaveProperty("source_event_version");
    expect(payload).not.toHaveProperty("original_occurrence_key");
    expect(payload).not.toHaveProperty("recurrence_scope");
    expect(payload.proposal.recurrence).toEqual(draft.recurrence);
  });

  it.each(["promote_event", "change_event"] as const)(
    "preserves the recurring source and occurrence for a %s request",
    (kind) => {
      const originalOccurrenceKey = "2026-12-19T15:00";
      const draft = draftFromEvent(sourceEvent, originalOccurrenceKey);

      const payload = requestCreateInput(
        "operation-2",
        kind,
        draft,
        self,
        sourceEvent,
        {
          kind: "edit",
          eventId: sourceEvent.id,
          originalOccurrenceKey,
        },
      );
      expect(payload).toMatchObject({
        source_event_id: "event-1",
        source_event_version: 7,
        original_occurrence_key: originalOccurrenceKey,
        recurrence_scope: "occurrence",
      });
      expect(payload.proposal.recurrence).toBeNull();
    },
  );

  it("keeps a series request explicit and fails closed for a mismatched editor source", () => {
    const originalOccurrenceKey = "2026-12-19T15:00";
    const draft = draftFromEvent(sourceEvent, originalOccurrenceKey);
    draft.editScope = "series";

    expect(
      requestCreateInput(
        "operation-series",
        "promote_event",
        draft,
        self,
        sourceEvent,
        {
          kind: "edit",
          eventId: sourceEvent.id,
          originalOccurrenceKey,
        },
      ),
    ).toMatchObject({
      source_event_id: sourceEvent.id,
      source_event_version: sourceEvent.version,
      original_occurrence_key: originalOccurrenceKey,
      recurrence_scope: "series",
      proposal: { recurrence: sourceEvent.recurrence },
    });

    expect(() =>
      requestCreateInput(
        "operation-stale",
        "promote_event",
        draft,
        self,
        sourceEvent,
        {
          kind: "edit",
          eventId: "different-event",
          originalOccurrenceKey,
        },
      ),
    ).toThrow(/Reopen it/);
  });

  it.each(["promote_event", "change_event"] as const)(
    "does not target recurrence for a one-off %s request opened from a range",
    (kind) => {
      const oneOffEvent = { ...sourceEvent, recurrence: null };
      const draft = draftFromEvent(oneOffEvent, "2026-12-19T15:00");
      draft.recurrence = sourceEvent.recurrence;

      const payload = requestCreateInput(
        "operation-one-off",
        kind,
        draft,
        self,
        oneOffEvent,
        {
          kind: "edit",
          eventId: oneOffEvent.id,
          originalOccurrenceKey: "2026-12-19T15:00",
        },
      );

      expect(payload.source_event_id).toBe("event-1");
      expect(payload.source_event_version).toBe(7);
      expect(payload).not.toHaveProperty("original_occurrence_key");
      expect(payload).not.toHaveProperty("recurrence_scope");
      expect(payload.proposal.recurrence).toEqual(sourceEvent.recurrence);
    },
  );
});
