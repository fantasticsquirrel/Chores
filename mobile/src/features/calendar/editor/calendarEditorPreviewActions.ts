import type {
  CalendarAvailabilityResponse,
  CalendarEvent,
  CalendarMember,
  CalendarRecurrenceImpactResponse,
  CalendarRecurrencePreviewResponse,
} from "@family-manager/family-api/models";
import type { MutableRefObject } from "react";

import { apiClient } from "../../../api/client";
import type { CalendarEditorMode } from "./CalendarEventEditor";
import { availabilityRequestForEvent } from "./editorAvailability";
import {
  eventTimeFromDraft,
  eventWriteFromDraft,
  validateDraft,
  type CalendarEditorDraft,
} from "./editorState";
import { eventChangesFromDraft } from "./editorChanges";

type Input = {
  alive: MutableRefObject<boolean>;
  availabilityEpoch: MutableRefObject<number>;
  authorityEpoch: MutableRefObject<number>;
  draft: CalendarEditorDraft;
  event: CalendarEvent | null;
  handleError(error: unknown): void;
  isChild: boolean;
  mode: CalendarEditorMode;
  self?: CalendarMember;
  writeLocked: boolean;
  setAvailability(value: CalendarAvailabilityResponse | null): void;
  setAvailabilityInput(value: string | null): void;
  setAvailabilityLoading(value: boolean): void;
  setBusy(value: boolean): void;
  setError(value: string | null): void;
  setFieldErrors(value: Record<string, string>): void;
  setOverlapAcknowledged(value: boolean): void;
  setRecurrenceImpact(value: CalendarRecurrenceImpactResponse | null): void;
  setRecurrencePreview(value: CalendarRecurrencePreviewResponse | null): void;
};

export function calendarEditorPreviewActions(input: Input) {
  const current = (epoch: number) =>
    input.alive.current &&
    input.authorityEpoch.current === epoch &&
    !input.writeLocked;
  const currentAvailability = (epoch: number, request: number) =>
    current(epoch) && input.availabilityEpoch.current === request;

  async function checkAvailability() {
    if (input.writeLocked) return;
    const validation = validateDraft(input.draft);
    if (
      validation.fieldErrors.start ||
      validation.fieldErrors.end ||
      validation.fieldErrors.timezone
    ) {
      input.setFieldErrors(validation.fieldErrors);
      input.setError("Enter a valid time before checking availability.");
      return;
    }
    const epoch = input.authorityEpoch.current;
    const requestEpoch = ++input.availabilityEpoch.current;
    const request = availabilityRequestForEvent(
      input.draft,
      eventWriteFromDraft(input.draft),
      input.event
        ? {
            event_id: input.event.id,
            ...(input.event.recurrence &&
            input.mode.kind === "edit" &&
            input.mode.originalOccurrenceKey
              ? { original_occurrence_key: input.mode.originalOccurrenceKey }
              : {}),
            expected_version: input.event.version,
          }
        : undefined,
      input.isChild ? input.self?.id : undefined,
    );
    input.setAvailabilityLoading(true);
    input.setAvailability(null);
    input.setAvailabilityInput(null);
    input.setOverlapAcknowledged(false);
    input.setError(null);
    try {
      const result = await apiClient.calendarAvailability(request);
      if (!currentAvailability(epoch, requestEpoch)) return;
      input.setAvailability(result);
      input.setAvailabilityInput(JSON.stringify(request));
      input.setOverlapAcknowledged(false);
    } catch (caught) {
      if (currentAvailability(epoch, requestEpoch)) input.handleError(caught);
    } finally {
      if (currentAvailability(epoch, requestEpoch))
        input.setAvailabilityLoading(false);
    }
  }

  async function previewRecurrence() {
    if (input.writeLocked || !input.draft.recurrence) return;
    const epoch = input.authorityEpoch.current;
    input.setBusy(true);
    input.setError(null);
    try {
      const result = await apiClient.calendarRecurrencePreview({
        time: eventTimeFromDraft(input.draft),
        recurrence: input.draft.recurrence,
        timezone: input.draft.timezone,
        count: 5,
      });
      if (current(epoch)) input.setRecurrencePreview(result);
    } catch (caught) {
      if (current(epoch)) input.handleError(caught);
    } finally {
      if (current(epoch)) input.setBusy(false);
    }
  }

  async function previewImpact() {
    if (input.writeLocked || !input.event || input.mode.kind !== "edit") return;
    const epoch = input.authorityEpoch.current;
    input.setBusy(true);
    input.setError(null);
    try {
      const result = await apiClient.calendarRecurrenceImpact(input.event.id, {
        expected_version: input.event.version,
        edit_scope: input.event.recurrence ? input.draft.editScope : "series",
        ...(input.event.recurrence && input.mode.originalOccurrenceKey
          ? { original_occurrence_key: input.mode.originalOccurrenceKey }
          : {}),
        changes: eventChangesFromDraft(
          input.draft,
          input.event,
          input.self?.id,
        ),
      });
      if (current(epoch)) input.setRecurrenceImpact(result);
    } catch (caught) {
      if (current(epoch)) input.handleError(caught);
    } finally {
      if (current(epoch)) input.setBusy(false);
    }
  }

  return { checkAvailability, previewImpact, previewRecurrence };
}
