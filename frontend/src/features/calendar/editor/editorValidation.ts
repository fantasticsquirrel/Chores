import type { EditorState } from "./editorState";

function validWebLink(value: string): boolean {
  if (!value.trim()) return true;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export function validationErrors(
  state: EditorState,
  canManageSchool: boolean,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!state.title.trim()) errors.title = "Enter a title.";
  if (!state.startDate) errors.start = "Choose a start date.";
  if (!state.endDate) errors.end = "Choose an end date.";
  const start = state.allDay
    ? state.startDate
    : `${state.startDate}T${state.startTime}`;
  const end = state.allDay
    ? state.endDate
    : `${state.endDate}T${state.endTime}`;
  if (start && end && end <= start) {
    errors.end = state.allDay
      ? "The exclusive end must be after the start date."
      : "The end must be after the start.";
  }
  if (
    !state.timezone.trim() ||
    (state.timezone !== "UTC" && !state.timezone.includes("/"))
  ) {
    errors.timezone = "Enter an IANA timezone such as Europe/Berlin.";
  }
  if (
    !Object.values(state.participantRoles).some(
      (role) => role === "required" || role === "driver",
    )
  ) {
    errors.participants = "Choose at least one required person or driver.";
  }
  if (state.scope === "selected" && state.viewers.length === 0) {
    errors.audience = "Choose at least one person who can see this event.";
  }
  if (state.recurrenceEnabled) {
    if (
      state.recurrence.frequency === "weekly" &&
      !state.recurrence.weekdays.length
    ) {
      errors.recurrence = "Choose at least one weekday.";
    }
    if (state.recurrence.end.kind === "on_date" && !state.recurrence.end.date) {
      errors.recurrence = "Choose when the recurrence ends.";
    }
  }
  if (state.screenMode === "safe_label" && !state.screenSafeLabel.trim()) {
    errors.screen = "Enter a safe wall label or keep the event hidden.";
  }
  if (canManageSchool && state.schoolEnabled && !state.schoolStudents.length) {
    errors.school = "Choose at least one student.";
  }
  if (
    canManageSchool &&
    state.schoolEnabled &&
    state.schoolStudents.some((id) => !state.participantRoles[id])
  ) {
    errors.school = "Each school student must be attending.";
  }
  if (!validWebLink(state.directionsUrl) || !validWebLink(state.meetingUrl)) {
    errors.links = "Links must start with http:// or https://.";
  }
  if (
    state.reminders.some(
      (rule) => rule.kind !== "none" && rule.channels.length === 0,
    )
  ) {
    errors.reminders = "Choose a delivery channel for each reminder.";
  }
  if (state.transportLegs.some((leg) => leg.end <= leg.start)) {
    errors.transport = "Each transport end must be after its start.";
  }
  return errors;
}
