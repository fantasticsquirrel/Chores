import type {
  CalendarCursor,
  CalendarDate,
  CalendarEvent,
  CalendarId,
  CalendarInstant,
  CalendarLocalDateTime,
  CalendarOccurrence,
  CalendarRecurrenceRule,
  CalendarReminderRule,
  CalendarResourceReservation,
  CalendarSourceLinkKind,
  CalendarTimezone,
  CalendarWeekday,
  EventBusyMode,
  EventParticipationRole,
  EventRsvpStatus,
  EventScope,
  EventStatus,
  EventTime,
  EventTransportLeg,
  RecurrenceEditScope,
} from "./calendar-core";

export type CalendarViewMode = "today" | "day" | "week" | "month" | "agenda";
export type CalendarWeekStart = "SU" | "MO";
export type CalendarTimeFormat = "12h" | "24h";
export type CalendarLayer = "events" | "chores" | "attendance" | "birthdays";

export type CalendarMemberMatch = `a${"ny"}` | "together" | "only";

export type CalendarFilter = {
  member_ids: CalendarId[];
  member_match: CalendarMemberMatch;
  include_visible_to: boolean;
  layers: CalendarLayer[];
  scopes: EventScope[];
  tags: string[];
  statuses: EventStatus[];
  busy_modes: EventBusyMode[];
  conflict?: boolean;
  location_query?: string;
  homeschool_only: boolean;
  show_completed_chores: boolean;
};

export type SavedCalendarView = {
  id: CalendarId;
  version: number;
  name: string;
  mode: CalendarViewMode;
  timezone: CalendarTimezone;
  week_start: "SU" | "MO";
  time_format: "12h" | "24h";
  filter: CalendarFilter;
};

export type CalendarSourceSummary = {
  layer: CalendarLayer;
  status: "complete" | "partial" | "unavailable" | "disabled";
  count: number;
  retry_token?: string;
};

export type CalendarRangeResponse = {
  occurrences: CalendarOccurrence[];
  source_summaries: CalendarSourceSummary[];
  coverage: {
    start: CalendarDate;
    end: CalendarDate;
    timezone: CalendarTimezone;
    complete: boolean;
  };
  next_cursor: CalendarCursor | null;
};

export type CalendarLayerItem = {
  id: CalendarId;
  layer: Exclude<CalendarLayer, "events">;
  date: CalendarDate;
  end_date_exclusive: CalendarDate;
  title: string;
  member_ids: CalendarId[];
  status: string;
  informational: true;
  href?: string;
  projected?: boolean;
};

export type CalendarRangeRequest = {
  start: CalendarDate;
  end: CalendarDate;
  timezone: CalendarTimezone;
  filter: CalendarFilter;
  cursor?: CalendarCursor;
  limit?: number;
};

export type CalendarSearchRequest = {
  q: string;
  start?: CalendarDate;
  end?: CalendarDate;
  timezone: CalendarTimezone;
  filter: CalendarFilter;
  cursor?: CalendarCursor;
  limit?: number;
};

type CalendarLayersRequestBase = {
  start: CalendarDate;
  end: CalendarDate;
  timezone: CalendarTimezone;
  member_match?: CalendarMemberMatch;
  include_completed_chores?: boolean;
  cursor?: CalendarCursor;
  limit?: number;
};

export type CalendarLayersRequest = CalendarLayersRequestBase &
  (
    | {
        layer: Array<Exclude<CalendarLayer, "events">>;
        member_id?: CalendarId;
        layers?: never;
        member_ids?: never;
      }
    | {
        layers: Array<Exclude<CalendarLayer, "events">>;
        member_ids?: CalendarId[];
        layer?: never;
        member_id?: never;
      }
  );

export type CalendarLayersResponse = {
  items: CalendarLayerItem[];
  source_summaries: CalendarSourceSummary[];
  next_cursor: CalendarCursor | null;
};

export type CreateCalendarViewRequest = Omit<
  SavedCalendarView,
  "id" | "version"
> & {
  operation_id: string;
};
export type UpdateCalendarViewRequest = {
  operation_id: string;
  expected_version: number;
  name?: string;
  mode?: CalendarViewMode;
  timezone?: CalendarTimezone;
  week_start?: "SU" | "MO";
  time_format?: "12h" | "24h";
  filter?: CalendarFilter;
};

export type EventWrite = {
  title: string;
  scope: EventScope;
  time: EventTime;
  organizer_member_id?: CalendarId;
  viewer_member_ids: CalendarId[];
  participants: Array<{ member_id: CalendarId; role: EventParticipationRole }>;
  guests: Array<{ display_name: string; role: "required" | "optional" }>;
  description?: string;
  private_notes?: string;
  place?: string;
  directions_url?: string;
  meeting_url?: string;
  color?: string;
  tags: string[];
  busy_mode: EventBusyMode;
  recurrence: CalendarRecurrenceRule | null;
  transport_legs: Array<Omit<EventTransportLeg, "id">>;
  resource_reservations: CalendarResourceReservation[];
  reminder_rules: CalendarReminderRule[];
  screen_publication: {
    mode: "hidden" | "title" | "safe_label";
    safe_label?: string;
  };
  school_link?: {
    student_member_ids: CalendarId[];
    subject_ids: CalendarId[];
  } | null;
  source_links: Array<{
    kind: CalendarSourceLinkKind;
    source_id: CalendarId;
  }>;
};

type NullableCalendarEventChangeField =
  | "description"
  | "private_notes"
  | "place"
  | "directions_url"
  | "meeting_url"
  | "color";

export type CalendarEventChanges = Omit<
  Partial<EventWrite>,
  NullableCalendarEventChangeField
> & {
  [Field in NullableCalendarEventChangeField]?: EventWrite[Field] | null;
};

export type CalendarMutationOptions = {
  operation_id: string;
  expected_version?: number;
  edit_scope?: RecurrenceEditScope;
  original_occurrence_key?: string;
  conflict_acknowledgement_token?: string;
};

export type CreateCalendarEventRequest = {
  operation_id: string;
  event: EventWrite;
  conflict_acknowledgement_token?: string;
};
export type UpdateCalendarEventRequest = CalendarMutationOptions & {
  expected_version: number;
  edit_scope: RecurrenceEditScope;
  changes: CalendarEventChanges;
};
export type CalendarEventMutationResult = {
  event: CalendarEvent;
  occurrence?: CalendarOccurrence;
  event_id?: CalendarId;
  version?: number;
  edit_scope?: RecurrenceEditScope;
  original_occurrence_key?: string | null;
};
export type CalendarDeleteResult = {
  event_id: CalendarId;
  version: number;
  edit_scope: RecurrenceEditScope;
  original_occurrence_key: string | null;
  deleted_at: CalendarInstant;
  recoverable_until: CalendarInstant;
};
export type DuplicateCalendarEventRequest = {
  operation_id: string;
  expected_version: number;
  original_occurrence_key?: string;
  time?: EventTime;
  title?: string;
};
export type CalendarRsvpRequest = {
  operation_id: string;
  expected_version: number;
  original_occurrence_key: string;
  response: EventRsvpStatus;
  comment?: string;
  proposed_time?: EventTime;
};

export type CalendarRecurrenceWarning = {
  code:
    | "nonexistent_time_skipped"
    | "ambiguous_time_earlier"
    | "short_month_skipped"
    | "leap_day_skipped"
    | "complexity_limit";
  message: string;
  date?: CalendarDate;
};
export type CalendarRecurrencePreviewRequest = {
  time: EventTime;
  recurrence: CalendarRecurrenceRule;
  timezone: CalendarTimezone;
  count?: number;
};
export type CalendarRecurrencePreviewResponse = {
  occurrences: Array<{
    original_occurrence_key: string;
    start: CalendarLocalDateTime | CalendarDate;
    end: CalendarLocalDateTime | CalendarDate;
    display_start_date: CalendarDate;
    display_end_date_exclusive: CalendarDate;
  }>;
  warnings: CalendarRecurrenceWarning[];
  checked_through: CalendarDate;
};
export type CalendarRecurrenceImpactRequest = {
  expected_version: number;
  edit_scope: RecurrenceEditScope;
  original_occurrence_key?: string;
  changes: CalendarEventChanges;
};
export type CalendarRecurrenceImpactResponse = {
  affected_dates: CalendarDate[];
  exception_count: number;
  reminder_count: number;
  unresolved_exception_keys: string[];
  warnings: CalendarRecurrenceWarning[];
};

export type CalendarAvailabilityRequest = {
  required_member_ids: CalendarId[];
  optional_member_ids: CalendarId[];
  resource_ids: CalendarId[];
  driver_member_ids: CalendarId[];
  duration_minutes: number;
  window_start: CalendarDate;
  window_end: CalendarDate;
  timezone: CalendarTimezone;
  earliest_local_time: string;
  latest_local_time: string;
  preferred_weekdays: CalendarWeekday[];
  step_minutes: number;
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  exclude?: {
    event_id: CalendarId;
    original_occurrence_key?: string;
    expected_version: number;
  };
  recurrence?: CalendarRecurrenceRule;
  proposed_candidate?: {
    time: EventTime;
    busy_mode?: EventBusyMode;
    transport_legs: Array<Omit<EventTransportLeg, "id">>;
    resource_reservations: CalendarResourceReservation[];
  };
};
export type CalendarAvailabilityConflict = {
  subject_kind: "member" | "resource";
  subject_id?: CalendarId;
  start: CalendarLocalDateTime;
  end: CalendarLocalDateTime;
  timezone: CalendarTimezone;
  severity: "blocking" | "warning" | "unknown";
  reason:
    | "busy"
    | "tentative"
    | "travel"
    | "buffer"
    | "resource_reserved"
    | "availability_unknown";
  label: string;
};
export type CalendarAvailabilityResponse = {
  conflicts: CalendarAvailabilityConflict[];
  alternatives: Array<{
    start: CalendarLocalDateTime;
    end: CalendarLocalDateTime;
    timezone: CalendarTimezone;
    optional_clash_count: number;
    travel_pressure: number;
    conflicts: CalendarAvailabilityConflict[];
  }>;
  checked_horizon: {
    start: CalendarDate;
    end: CalendarDate;
    complete: boolean;
    occurrence_count: number;
  };
  conflict_acknowledgement_token?: string;
};
