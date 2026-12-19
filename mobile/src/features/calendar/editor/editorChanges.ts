import type {
  CalendarEvent,
  CalendarEventChanges,
} from "@family-manager/family-api/models";

import {
  draftFromEvent,
  eventWriteFromDraft,
  type CalendarEditorDraft,
} from "./editorState";

export function eventChangesFromDraft(
  draft: CalendarEditorDraft,
  event: CalendarEvent,
  actorMemberId?: string,
  requestedDraft: CalendarEditorDraft = draft,
): CalendarEventChanges {
  const desired = eventWriteFromDraft(draft);
  const requested = eventWriteFromDraft(requestedDraft);
  const baselineDraft = draftFromEvent(event);
  const baseline = eventWriteFromDraft(baselineDraft);
  const changes: CalendarEventChanges = {};
  const ordinaryKeys = [
    "title",
    "scope",
    "time",
    "viewer_member_ids",
    "participants",
    "guests",
    "description",
    "place",
    "color",
    "tags",
    "busy_mode",
    "recurrence",
    "transport_legs",
    "resource_reservations",
  ] as const;

  for (const key of ordinaryKeys) {
    if (!same(requested[key], baseline[key])) {
      Object.assign(changes, { [key]: desired[key] ?? clearedValue(key) });
    }
  }

  if (
    event.allowed_actions.includes("manage_display") &&
    !same(requested.screen_publication, baseline.screen_publication)
  ) {
    changes.screen_publication = desired.screen_publication;
  }
  if (
    event.allowed_actions.includes("manage_school_link") &&
    !same(requested.school_link, baseline.school_link)
  ) {
    changes.school_link = desired.school_link ?? null;
  }
  if (!same(requested.source_links, baseline.source_links)) {
    changes.source_links = desired.source_links;
  }

  const canEditPrivate =
    draft.privateFieldsAvailable &&
    actorMemberId === event.created_by_member_id;
  if (canEditPrivate) {
    const privateText = [
      ["private_notes", draft.privateNotes, baselineDraft.privateNotes],
      ["directions_url", draft.directionsUrl, baselineDraft.directionsUrl],
      ["meeting_url", draft.meetingUrl, baselineDraft.meetingUrl],
    ] as const;
    for (const [key, value, oldValue] of privateText) {
      if (value.trim() !== oldValue.trim()) changes[key] = value.trim() || null;
    }
    if (!same(draft.reminderRules, baselineDraft.reminderRules)) {
      changes.reminder_rules = draft.reminderRules.slice(0, 5);
    }
  }

  return changes;
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function clearedValue(key: string): string | null {
  return key === "color" ? null : "";
}
