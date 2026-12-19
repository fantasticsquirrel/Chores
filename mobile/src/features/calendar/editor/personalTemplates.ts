import type {
  CalendarReminderRule,
  CalendarTemplate,
  CalendarTemplateReminderRule,
  CalendarTemplateWrite,
} from "@family-manager/family-api/models";

import {
  datePart,
  durationMinutes,
  timePart,
  type CalendarEditorDraft,
} from "./editorState";

function templateReminder(
  rule: CalendarReminderRule,
): CalendarTemplateReminderRule {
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
  reminders: CalendarReminderRule[],
): CalendarTemplateReminderRule[] {
  const explicitNone = reminders.find((rule) => rule.kind === "none");
  return explicitNone
    ? [templateReminder(explicitNone)]
    : reminders.slice(0, 5).map(templateReminder);
}

export function templateWriteFromDraft(
  draft: CalendarEditorDraft,
  name: string,
  useCurrentReminders: boolean,
): CalendarTemplateWrite {
  const duration = durationMinutes(draft);
  if (!draft.allDay && (duration < 1 || duration > 10_080)) {
    throw new Error("Template duration must be between 1 minute and 7 days.");
  }
  const common = {
    name: name.trim(),
    title: draft.title.trim(),
    color: draft.color.trim() || null,
    tags: tagsFromText(draft.tagsText),
    reminder_rules: useCurrentReminders
      ? savedReminders(draft.reminderRules)
      : null,
  };
  return draft.allDay
    ? { ...common, all_day: true }
    : { ...common, all_day: false, duration_minutes: duration };
}

export function applyTemplateToDraft(
  draft: CalendarEditorDraft,
  template: CalendarTemplate,
): CalendarEditorDraft {
  const startDate = datePart(draft.start);
  const startTime = draft.allDay ? "09:00" : timePart(draft.start);
  const start = template.all_day ? startDate : `${startDate}T${startTime}`;
  const end = template.all_day
    ? addDays(startDate, 1)
    : addMinutes(start, template.duration_minutes ?? 60);
  return {
    ...draft,
    title: template.title,
    color: template.color ?? "",
    tagsText: template.tags.join(", "),
    allDay: template.all_day,
    start,
    end,
    ...(template.reminder_rules === null
      ? {}
      : {
          reminderRules: template.reminder_rules.map((rule) => ({ ...rule })),
        }),
  };
}

export function hasTemplateFields(draft: CalendarEditorDraft): boolean {
  return Boolean(
    draft.title.trim() ||
    draft.color.trim() ||
    draft.tagsText.trim() ||
    draft.reminderRules.length,
  );
}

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

function addMinutes(value: string, minutes: number): string {
  const date = new Date(`${value}:00Z`);
  date.setUTCMinutes(date.getUTCMinutes() + minutes);
  return date.toISOString().slice(0, 16);
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
