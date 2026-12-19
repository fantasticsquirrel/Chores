import type {
  CalendarCursor,
  CalendarDate,
  CalendarId,
  CalendarInstant,
  RecurrenceEditScope,
} from "./calendar-core";

export type CalendarTrashRestore = {
  event_id: CalendarId;
  expected_version: number;
  edit_scope: RecurrenceEditScope;
  original_occurrence_key: string | null;
};

export type CalendarTrashItem = {
  event_id: CalendarId;
  title: string;
  version: number;
  edit_scope: RecurrenceEditScope;
  original_occurrence_key: string | null;
  occurrence_date: CalendarDate;
  deleted_at: CalendarInstant;
  recoverable_until: CalendarInstant;
  restore: CalendarTrashRestore;
};

export type CalendarTrashRequest = {
  cursor?: CalendarCursor;
  limit?: number;
};

export type CalendarTrashPage = {
  items: CalendarTrashItem[];
  next_cursor: CalendarCursor | null;
};
