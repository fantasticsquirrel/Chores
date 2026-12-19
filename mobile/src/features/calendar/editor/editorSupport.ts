import type {
  CalendarEvent,
  CalendarMember,
  CreateCalendarRequest,
} from "@family-manager/family-api/models";

import { ApiClientError } from "../../../api/client";
import type {
  CalendarEditorMode,
  CalendarEditorResult,
  CalendarEventEditorProps,
} from "./CalendarEventEditor";
import {
  draftFromSeed,
  durationMinutes,
  eventTimeFromDraft,
  type CalendarEditorDraft,
} from "./editorState";

export function initialDraft(
  mode: CalendarEditorMode,
  timezone: string,
  members: CalendarEventEditorProps["members"],
) {
  return mode.kind === "create"
    ? draftFromSeed(mode.seed, timezone, members)
    : draftFromSeed(
        { date: new Date().toISOString().slice(0, 10) },
        timezone,
        members,
      );
}

export function calendarDomainError(error: unknown) {
  if (
    !(error instanceof ApiClientError) ||
    !error.data ||
    typeof error.data !== "object"
  )
    return null;
  const value = error.data as {
    error?: {
      code?: string;
      message?: string;
      field_errors?: Array<{ field: string; message: string }>;
      conflict_token?: string;
    };
  };
  return value.error?.code && value.error.message ? value.error : null;
}

export function fieldKey(field: string): string {
  const last = field.split(".").at(-1) ?? field;
  return (
    (
      {
        directions_url: "directionsUrl",
        meeting_url: "meetingUrl",
      } as Record<string, string>
    )[last] ?? last
  );
}

export function resultPayload(
  event: CalendarEvent,
  affectedDates: string[],
  originalOccurrenceKey?: string,
): CalendarEditorResult {
  return { eventId: event.id, originalOccurrenceKey, affectedDates };
}

export function requestCreateInput(
  operationId: string,
  kind: CreateCalendarRequest["kind"],
  draft: CalendarEditorDraft,
  self: CalendarMember,
  event: CalendarEvent | null,
  mode: CalendarEditorMode,
): CreateCalendarRequest {
  const hasRecurringSource = event?.recurrence != null;
  if (
    hasRecurringSource &&
    (mode.kind !== "edit" ||
      mode.eventId !== event.id ||
      !mode.originalOccurrenceKey?.trim())
  ) {
    throw new Error(
      "This occurrence changed. Reopen it before sending the request.",
    );
  }
  return {
    operation_id: operationId,
    kind,
    ...(event
      ? { source_event_id: event.id, source_event_version: event.version }
      : {}),
    ...(hasRecurringSource && mode.kind === "edit"
      ? {
          original_occurrence_key: mode.originalOccurrenceKey!,
          recurrence_scope: draft.editScope,
        }
      : {}),
    proposal: {
      title: draft.title.trim(),
      time: eventTimeFromDraft(draft),
      requested_scope: draft.scope === "personal" ? "selected" : draft.scope,
      suggested_member_ids: [...new Set([...draft.viewerMemberIds, self.id])],
      duration_minutes: durationMinutes(draft),
      ...(draft.description.trim()
        ? { public_description: draft.description.trim() }
        : {}),
      needs_ride: draft.needsRide,
      recurrence:
        hasRecurringSource && draft.editScope === "occurrence"
          ? null
          : draft.recurrence,
      private_fields_present: Boolean(
        draft.privateNotes.trim() ||
        draft.directionsUrl.trim() ||
        draft.meetingUrl.trim(),
      ),
    },
    ...(draft.requesterNote.trim()
      ? { requester_note: draft.requesterNote.trim() }
      : {}),
  };
}
