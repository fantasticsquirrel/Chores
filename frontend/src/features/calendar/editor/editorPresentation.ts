import type { CalendarEventEditorProps } from "./types";
import type { EditorState } from "./editorState";

export function editorErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Could not save this event.";
}

export function applyEditorAlternative(
  state: EditorState,
  start: string,
  end: string,
  timezone: string,
): EditorState {
  const [startDate, startTime] = start.split("T");
  const [endDate, endTime] = end.split("T");
  return {
    ...state,
    allDay: false,
    startDate,
    startTime: startTime.slice(0, 5),
    endDate,
    endTime: endTime.slice(0, 5),
    timezone,
  };
}

export function editorTitle(
  context: CalendarEventEditorProps["context"],
): string {
  if (
    context.mode === "request" &&
    context.actor_kind === "child" &&
    context.event?.scope === "personal"
  )
    return "Share personal plan";
  if (context.mode === "edit") return "Edit event";
  if (context.mode === "duplicate") return "Duplicate event";
  if (context.mode === "request") return "Review change";
  return "Add an event";
}
