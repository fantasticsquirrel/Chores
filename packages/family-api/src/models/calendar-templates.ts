import type { CalendarId, CalendarReminderRule } from "./calendar-core";

export type CalendarTemplateReminderRule = Omit<CalendarReminderRule, "id">;

/** Reusable personal defaults only; no date, audience, recurrence, or source identity. */
export type CalendarTemplate = {
  id: CalendarId;
  version: number;
  name: string;
  title: string;
  color: string | null;
  tags: string[];
  all_day: boolean;
  duration_minutes: number | null;
  reminder_rules: CalendarTemplateReminderRule[] | null;
};

export type CalendarTemplateWrite = {
  name: string;
  title: string;
  color?: string | null;
  tags?: string[];
  reminder_rules?: CalendarTemplateReminderRule[] | null;
} & (
  | { all_day: true; duration_minutes?: null }
  | { all_day: false; duration_minutes: number }
);

export type CreateCalendarTemplateRequest = {
  operation_id: string;
  template: CalendarTemplateWrite;
};

export type DeleteCalendarTemplateRequest = {
  operation_id: string;
  expected_version: number;
};

export type CalendarTemplateDeleteResult = {
  id: CalendarId;
  version: number;
};
