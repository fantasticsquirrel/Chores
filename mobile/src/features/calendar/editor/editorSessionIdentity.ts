import type {
  CalendarEventEditorProps,
  CalendarEditorMode,
} from "./CalendarEventEditor";

export function calendarEditorModeKey(mode: CalendarEditorMode): string {
  return mode.kind === "create"
    ? `create:${JSON.stringify(mode.seed)}`
    : `edit:${mode.eventId}:${mode.originalOccurrenceKey ?? ""}`;
}

export function calendarEditorSessionKey(
  props: Pick<CalendarEventEditorProps, "members" | "mode">,
): string {
  const actor = props.members.find((member) => member.is_self)?.id ?? "unknown";
  return `${actor}:${calendarEditorModeKey(props.mode)}`;
}
