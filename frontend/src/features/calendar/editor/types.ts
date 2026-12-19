import type {
  AvailabilityInput,
  AvailabilityResponse,
  CalendarEventChanges as SharedCalendarEventChanges,
  CalendarEvent,
  CalendarMember,
  CalendarOccurrence,
  CalendarRecurrenceImpactResponse,
  EditScope,
  EventWrite,
  RecurrenceRule,
} from "@family-manager/family-api";

export type CalendarEditorMode = "create" | "edit" | "duplicate" | "request";

export interface CalendarEditorContext {
  mode: CalendarEditorMode;
  actor_kind: "parent" | "child";
  can_manage: boolean;
  timezone: string;
  week_start: "SU" | "MO";
  time_format: "12h" | "24h";
  members: CalendarMember[];
  initial_date: string;
  initial_start_local?: string;
  initial_end_local?: string;
  preselected_member_ids: string[];
  event?: CalendarEvent;
  occurrence?: CalendarOccurrence;
}

export interface CalendarEditorSubmit {
  event: EventWrite;
  changes?: CalendarEventChanges;
  expected_version?: number;
  edit_scope?: EditScope;
  original_occurrence_key?: string;
  conflict_acknowledgement_token?: string;
  request_action?: "save_personal" | "ask_to_share" | "request_change";
}

export type CalendarEventChanges = SharedCalendarEventChanges;

export interface CalendarEditorResult {
  event: CalendarEvent;
  occurrence?: CalendarOccurrence;
  affected_dates: string[];
}

export interface CalendarEventEditorProps {
  open: boolean;
  context: CalendarEditorContext;
  busy: boolean;
  write_locked?: boolean;
  server_error?: string | null;
  private_fields_available?: boolean;
  can_manage_display?: boolean;
  onDismiss: () => void;
  onSubmit: (input: CalendarEditorSubmit) => Promise<CalendarEditorResult>;
  onDelete?: (input: {
    expected_version: number;
    edit_scope: EditScope;
    original_occurrence_key?: string;
  }) => Promise<void>;
  onCheckAvailability: (
    input: AvailabilityInput,
  ) => Promise<AvailabilityResponse>;
  onPreviewRecurrence: (input: {
    time: EventWrite["time"];
    recurrence: RecurrenceRule;
    timezone: string;
    count?: number;
  }) => Promise<{
    occurrences: Array<{
      original_occurrence_key: string;
      start: string;
      end: string;
      display_start_date: string;
      display_end_date_exclusive: string;
    }>;
    warnings: Array<{ code: string; message: string; date?: string }>;
    checked_through: string;
  }>;
  onPreviewRecurrenceImpact?: (input: {
    expected_version: number;
    edit_scope: EditScope;
    original_occurrence_key?: string;
    changes: CalendarEventChanges;
  }) => Promise<CalendarRecurrenceImpactResponse>;
}

export type RecurrencePreview = Awaited<
  ReturnType<CalendarEventEditorProps["onPreviewRecurrence"]>
>;
