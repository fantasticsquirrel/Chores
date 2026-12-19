import type {
  CalendarEvent,
  CalendarOccurrence,
  CalendarTrashRestore,
} from "@family-manager/family-api";
import type { CalendarEditorContext } from "../editor";

export type CalendarEditorState = {
  mode: CalendarEditorContext["mode"];
  date: string;
  event?: CalendarEvent;
  occurrence?: CalendarOccurrence;
};

export type CalendarUndoDelete = {
  restore: CalendarTrashRestore;
  recoverableUntil: string;
  operationId: string;
  conflictToken?: string;
};
