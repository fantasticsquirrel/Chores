import type {
  CalendarEvent,
  EventRsvpStatus,
} from "@family-manager/family-api/models";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";

import { apiClient } from "../../../api/client";
import type {
  CalendarEventEditorProps,
  CalendarEditorMode,
} from "./CalendarEventEditor";
import { eventTimeFromDraft, type CalendarEditorDraft } from "./editorState";
import { resultPayload } from "./editorSupport";

type Input = {
  alive: MutableRefObject<boolean>;
  busy: boolean;
  draft: CalendarEditorDraft;
  event: CalendarEvent | null;
  mode: CalendarEditorMode;
  writeLocked: boolean;
  onSaved: CalendarEventEditorProps["onSaved"];
  handleError(error: unknown): void;
  operationId(action: string, key?: string): string;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setEvent: Dispatch<SetStateAction<CalendarEvent | null>>;
};

export function useCalendarEventActions(input: Input) {
  async function eventAction(
    action: "duplicate" | "cancel" | "restore" | "delete",
    copy?: { title: string; start: string; end: string },
  ) {
    const { event, mode } = input;
    if (
      !event ||
      input.busy ||
      input.writeLocked ||
      !event.allowed_actions.includes(action)
    )
      return;
    const recurringSource = event.recurrence != null;
    if (
      ["delete", "cancel", "restore"].includes(action) &&
      event.recurrence &&
      (mode.kind !== "edit" || !mode.originalOccurrenceKey)
    ) {
      input.setError(
        "Open a specific recurring event before changing this scope.",
      );
      return;
    }
    input.setBusy(true);
    input.setError(null);
    try {
      const id = input.operationId(
        action,
        action === "duplicate"
          ? `${event.id}:${event.version}:${JSON.stringify(copy ?? {})}`
          : `${event.id}:${event.version}:${input.draft.editScope}`,
      );
      if (action === "duplicate") {
        const result = await apiClient.calendarDuplicate(event.id, {
          operation_id: id,
          expected_version: event.version,
          ...(recurringSource && mode.kind === "edit" && mode.originalOccurrenceKey
            ? { original_occurrence_key: mode.originalOccurrenceKey }
            : {}),
          ...(copy?.title.trim() ? { title: copy.title.trim() } : {}),
          ...(copy
            ? {
                time: eventTimeFromDraft({
                  ...input.draft,
                  start: copy.start,
                  end: copy.end,
                }),
              }
            : {}),
        });
        if (input.alive.current)
          input.onSaved(
            resultPayload(
              result.result.event,
              result.affected_dates,
              result.result.occurrence?.original_occurrence_key,
            ),
          );
        return;
      }
      const request = {
        operation_id: id,
        expected_version: event.version,
        edit_scope: recurringSource ? input.draft.editScope : "series",
        ...(recurringSource && mode.kind === "edit" && mode.originalOccurrenceKey
          ? { original_occurrence_key: mode.originalOccurrenceKey }
          : {}),
      };
      if (action === "delete") {
        const result = await apiClient.calendarDelete(event.id, request);
        if (input.alive.current)
          input.onSaved({
            eventId: result.result.event_id,
            originalOccurrenceKey:
              result.result.original_occurrence_key ?? undefined,
            affectedDates: result.affected_dates,
            deleted: {
              restore: {
                event_id: result.result.event_id,
                expected_version: result.result.version,
                edit_scope: result.result.edit_scope,
                original_occurrence_key: result.result.original_occurrence_key,
              },
              recoverableUntil: result.result.recoverable_until,
            },
          });
      } else {
        const result =
          action === "cancel"
            ? await apiClient.calendarCancel(event.id, request)
            : await apiClient.calendarRestore(event.id, request);
        if (input.alive.current)
          input.onSaved(
            resultPayload(
              result.result.event,
              result.affected_dates,
              result.result.occurrence?.original_occurrence_key ??
                (recurringSource && mode.kind === "edit"
                  ? mode.originalOccurrenceKey
                  : undefined),
            ),
          );
      }
    } catch (caught) {
      input.handleError(caught);
    } finally {
      if (input.alive.current) input.setBusy(false);
    }
  }

  async function rsvp(response: EventRsvpStatus) {
    const { event, mode } = input;
    if (
      !event ||
      input.busy ||
      input.writeLocked ||
      !event.allowed_actions.includes("rsvp")
    )
      return;
    const loadedOccurrenceKey =
      (mode.kind === "edit" ? mode.originalOccurrenceKey : undefined) ??
      event.time.start;
    const originalOccurrenceKey =
      event.time.all_day && loadedOccurrenceKey.length === 10
        ? `${loadedOccurrenceKey}T00:00`
        : loadedOccurrenceKey;
    input.setBusy(true);
    input.setError(null);
    try {
      const result = await apiClient.calendarRsvp(event.id, {
        operation_id: input.operationId(
          `rsvp:${response}`,
          `${event.id}:${event.version}:${response}`,
        ),
        expected_version: event.version,
        original_occurrence_key: originalOccurrenceKey,
        response,
      });
      if (input.alive.current) input.setEvent(result.result.event);
    } catch (caught) {
      input.handleError(caught);
    } finally {
      if (input.alive.current) input.setBusy(false);
    }
  }

  return {
    duplicate: (copy?: { title: string; start: string; end: string }) =>
      eventAction("duplicate", copy),
    cancel: () => eventAction("cancel"),
    restore: () => eventAction("restore"),
    remove: () => eventAction("delete"),
    rsvp,
  };
}
