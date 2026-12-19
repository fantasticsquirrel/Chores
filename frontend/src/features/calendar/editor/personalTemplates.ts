import type {
  CalendarTemplate,
  CalendarTemplateReminderRule,
  CalendarTemplateWrite,
} from "@family-manager/family-api";

import {
  addCalendarDays,
  addMinutesToLocal,
  draftKey,
  type EditorState,
  type ReminderDraft,
} from "./editorState";

function tagsFromText(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
}

function templateReminder(rule: ReminderDraft): CalendarTemplateReminderRule {
  const channels =
    rule.kind === "none" && rule.channels.length === 0
      ? (["in_app"] as const)
      : rule.channels;
  if (rule.kind === "offset") {
    return {
      kind: rule.kind,
      amount: rule.amount ?? 15,
      unit: rule.unit ?? "minutes",
      channels: [...channels],
    };
  }
  if (rule.kind === "local_time") {
    return {
      kind: rule.kind,
      local_time: rule.local_time ?? "09:00",
      channels: [...channels],
    };
  }
  return { kind: rule.kind, channels: [...channels] };
}

function savedReminders(
  reminders: ReminderDraft[],
): CalendarTemplateReminderRule[] {
  const explicitNone = reminders.find((rule) => rule.kind === "none");
  return explicitNone
    ? [templateReminder(explicitNone)]
    : reminders.slice(0, 5).map(templateReminder);
}

export function templateWriteFromState(
  state: EditorState,
  name: string,
  useCurrentReminders: boolean,
): CalendarTemplateWrite {
  const duration = durationMinutes(state);
  if (!state.allDay && (duration < 1 || duration > 10_080)) {
    throw new Error("Template duration must be between 1 minute and 7 days.");
  }
  const common = {
    name: name.trim(),
    title: state.title.trim(),
    color: state.color.trim() || null,
    tags: tagsFromText(state.tags),
    reminder_rules: useCurrentReminders
      ? savedReminders(state.reminders)
      : null,
  };
  return state.allDay
    ? { ...common, all_day: true }
    : { ...common, all_day: false, duration_minutes: duration };
}

export function applyTemplateToState(
  state: EditorState,
  template: CalendarTemplate,
): EditorState {
  const end = template.all_day
    ? `${addCalendarDays(state.startDate, 1)}T${state.endTime}`
    : addMinutesToLocal(
        `${state.startDate}T${state.startTime}`,
        template.duration_minutes ?? 60,
      );
  const [endDate, endTime = state.endTime] = end.split("T");
  return {
    ...state,
    title: template.title,
    color: template.color ?? "",
    tags: template.tags.join(", "),
    allDay: template.all_day,
    endDate,
    endTime,
    ...(template.reminder_rules === null
      ? {}
      : {
          reminders: template.reminder_rules.map((rule) => ({
            ...rule,
            key: draftKey("reminder"),
          })),
        }),
  };
}

export function hasTemplateFields(state: EditorState): boolean {
  return Boolean(
    state.title.trim() ||
    state.color.trim() ||
    state.tags.trim() ||
    state.reminders.length,
  );
}

function durationMinutes(state: EditorState): number {
  const start = Date.parse(`${state.startDate}T${state.startTime}:00Z`);
  const end = Date.parse(`${state.endDate}T${state.endTime}:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.round((end - start) / 60_000);
}
