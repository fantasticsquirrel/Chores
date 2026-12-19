import type {
  CalendarDate,
  CalendarEvent,
  CalendarId,
  CalendarInstant,
  CalendarMember,
  CalendarRecurrenceRule,
  CalendarReminderChannel,
  CalendarReminderRule,
  CalendarTimezone,
  EventScope,
  EventTime,
  RecurrenceEditScope,
} from "./calendar-core";
import type { CalendarFilter, EventWrite } from "./calendar-planning";

export type CalendarRequestState =
  | "pending"
  | "approved"
  | "declined"
  | "withdrawn"
  | "changes_requested"
  | "expired";
export type CalendarRequestKind =
  | "new_event"
  | "promote_event"
  | "change_event"
  | "cancel_event";
export type CalendarProposal = {
  title: string;
  time: EventTime;
  requested_scope: EventScope;
  suggested_member_ids: CalendarId[];
  duration_minutes?: number;
  public_description?: string;
  needs_ride: boolean;
  recurrence?: CalendarRecurrenceRule | null;
  private_fields_present: boolean;
};
export type CalendarRequest = {
  id: CalendarId;
  version: number;
  kind: CalendarRequestKind;
  state: CalendarRequestState;
  requester_member: Pick<CalendarMember, "id" | "display_name" | "accent">;
  source_event_id?: CalendarId;
  source_event_version?: number;
  original_occurrence_key?: string;
  recurrence_scope?: RecurrenceEditScope;
  proposal: CalendarProposal;
  requester_note?: string;
  decision_note?: string;
  created_at: CalendarInstant;
  updated_at: CalendarInstant;
  expires_at: CalendarInstant;
  decided_at?: CalendarInstant;
  published_event_id?: CalendarId;
  allowed_actions: Array<"view" | "revise" | "withdraw" | "decide">;
};
export type CreateCalendarRequest = {
  operation_id: string;
  kind: CalendarRequestKind;
  source_event_id?: CalendarId;
  source_event_version?: number;
  original_occurrence_key?: string;
  recurrence_scope?: RecurrenceEditScope;
  proposal: CalendarProposal;
  requester_note?: string;
};
export type UpdateCalendarRequest = {
  operation_id: string;
  expected_version: number;
  proposal: CalendarProposal;
  requester_note?: string;
};
export type CalendarRequestDecisionRequest = {
  operation_id: string;
  expected_version: number;
  decision: "approve" | "edit_and_approve" | "suggest_change" | "decline";
  source_event_expected_version?: number;
  published_event?: EventWrite;
  decision_note?: string;
  conflict_acknowledgement_token?: string;
};
export type CalendarRequestDecisionResult = {
  request: CalendarRequest;
  published_event?: CalendarEvent;
};

export type CalendarResource = {
  id: CalendarId;
  version: number;
  name: string;
  kind: "vehicle" | "room" | "equipment" | "other";
  color?: string;
  active: boolean;
  allowed_actions: Array<"view" | "manage">;
};
export type CreateCalendarResourceRequest = {
  operation_id: string;
  name: string;
  kind: CalendarResource["kind"];
  color?: string;
  active?: boolean;
};
export type UpdateCalendarResourceRequest = {
  operation_id: string;
  expected_version: number;
  name?: string;
  kind?: CalendarResource["kind"];
  color?: string | null;
  active?: boolean;
};

export type CalendarReminderChannelState = {
  channel: CalendarReminderChannel;
  state: "enabled" | "disabled" | "permission_denied" | "unavailable";
};
export type CalendarReminderPreferences = {
  version: number;
  default_timed_rules: CalendarReminderRule[];
  default_all_day_rules: CalendarReminderRule[];
  categories: Array<{ tag: string; rules: CalendarReminderRule[] }>;
  invitations: boolean;
  upcoming: boolean;
  request_decisions: boolean;
  changes: boolean;
  cancellations: boolean;
  conflict_alerts: boolean;
  morning_digest: boolean;
  weekly_digest: boolean;
  quiet_hours: {
    enabled: boolean;
    start: string;
    end: string;
    timezone: CalendarTimezone;
  };
  channel_states: CalendarReminderChannelState[];
};
export type CalendarReminderPreferencesResponse = {
  preferences: CalendarReminderPreferences;
  next_alert?: {
    at: CalendarInstant;
    channel: CalendarReminderChannel;
    state: CalendarReminderChannelState["state"];
  };
};
export type UpdateCalendarReminderPreferencesRequest = {
  operation_id: string;
  expected_version: number;
  changes: CalendarReminderPreferenceChanges;
};

export type CalendarReminderPreferenceChanges = Partial<
  Pick<
    CalendarReminderPreferences,
    | "default_timed_rules"
    | "default_all_day_rules"
    | "categories"
    | "invitations"
    | "upcoming"
    | "request_decisions"
    | "changes"
    | "cancellations"
    | "conflict_alerts"
    | "morning_digest"
    | "weekly_digest"
    | "quiet_hours"
  >
> & {
  browser_push_state?: CalendarReminderChannelState["state"];
  native_push_state?: CalendarReminderChannelState["state"];
};

export type CalendarIcsImportPreview = {
  id: CalendarId;
  expires_at: CalendarInstant;
  timezone_choices_required: Array<{
    source_tzid: string;
    candidates: CalendarTimezone[];
  }>;
  items: Array<{
    id: CalendarId;
    title: string;
    time: EventTime;
    source_tzid?: string | null;
    recurrence: CalendarRecurrenceRule | null;
    exception_count: number;
    duplicate: boolean;
    conflict_count: number;
    warnings: string[];
    action: "create" | "skip" | "review_update";
  }>;
  skipped: Array<{ component_index: number; reason: string }>;
};
export type CalendarImportCommitRequest = {
  operation_id: string;
  selections: Array<{
    item_id: CalendarId;
    action: "create" | "skip" | "review_update";
    timezone?: CalendarTimezone;
    publish: boolean;
  }>;
};
export type CalendarImportCommitResult = {
  created_event_ids: CalendarId[];
  updated_event_ids: CalendarId[];
  skipped_count: number;
};
export type CalendarExportRequest = {
  operation_id: string;
  start: CalendarDate;
  end: CalendarDate;
  timezone: CalendarTimezone;
  filter: CalendarFilter;
  event_ids?: CalendarId[];
  include_cancelled: boolean;
};
