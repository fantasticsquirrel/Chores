import type { CalendarEvent, CalendarMember, CreateCalendarRequest } from "@family-manager/family-api/models";

import { apiClient } from "../../../api/client";
import type { CalendarEditorMode } from "./CalendarEventEditor";
import { validateDraft, type CalendarEditorDraft } from "./editorState";
import { requestCreateInput } from "./editorSupport";

export async function submitCalendarRequest({
  busy,
  currentKey,
  draft,
  event,
  handleError,
  isAlive,
  kind,
  mode,
  onClose,
  operationId,
  resetOperation,
  self,
  setBaseline,
  setBusy,
  setError,
  setFieldErrors,
}: {
  busy: boolean;
  currentKey: string;
  draft: CalendarEditorDraft;
  event: CalendarEvent | null;
  handleError: (error: unknown) => void;
  isAlive: () => boolean;
  kind: CreateCalendarRequest["kind"];
  mode: CalendarEditorMode;
  onClose: () => void;
  operationId: (action: string) => string;
  resetOperation: () => void;
  self?: CalendarMember;
  setBaseline: (value: string) => void;
  setBusy: (value: boolean) => void;
  setError: (value: string | null) => void;
  setFieldErrors: (value: Record<string, string>) => void;
}): Promise<void> {
  if (!self || busy) return;
  const validation = validateDraft(draft);
  if (!validation.valid) {
    setFieldErrors(validation.fieldErrors);
    setError(validation.message ?? "Check the proposal details.");
    return;
  }
  setBusy(true);
  setError(null);
  try {
    await apiClient.calendarRequestCreate(requestCreateInput(operationId(`request:${kind}`), kind, draft, self, event, mode));
    if (!isAlive()) return;
    setBaseline(currentKey);
    resetOperation();
    onClose();
  } catch (error) {
    handleError(error);
  } finally {
    if (isAlive()) setBusy(false);
  }
}
