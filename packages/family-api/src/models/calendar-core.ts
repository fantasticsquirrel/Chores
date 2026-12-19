export type CalendarId = string;
export type CalendarDate = string;
export type CalendarLocalDateTime = string;
export type CalendarInstant = string;
export type CalendarTimezone = string;
export type CalendarCursor = string;

export type CalendarPage<T> = {
  items: T[];
  next_cursor: CalendarCursor | null;
};

export type CalendarMutation<T> = {
  result: T;
  operation_id: string;
  replayed: boolean;
  affected_dates: CalendarDate[];
};

export type CalendarFieldError = {
  field: string;
  code: string;
  message: string;
};

export type CalendarErrorCode =
  | "validation_error"
  | "not_authenticated"
  | "forbidden"
  | "not_found"
  | "stale_version"
  | "conflict_changed"
  | "conflict_ack_required"
  | "operation_reused"
  | "invalid_recurrence"
  | "invalid_local_time"
  | "ambiguous_local_time"
  | "range_too_large"
  | "page_incomplete"
  | "pairing_expired"
  | "pairing_pending"
  | "device_revoked"
  | "file_too_large"
  | "import_too_large"
  | "unsupported_ics"
  | "rate_limited"
  | "service_unavailable";

export type CalendarErrorBody = {
  error: {
    code: CalendarErrorCode;
    message: string;
    field_errors?: CalendarFieldError[];
    current_version?: number;
    conflict_token?: string;
    retry_after_seconds?: number;
    request_id?: string;
  };
};

export type CalendarMember = {
  id: CalendarId;
  kind: "parent" | "child";
  display_name: string;
  accent: string;
  active_from: CalendarDate | null;
  active_until: CalendarDate | null;
  is_self: boolean;
  can_view: boolean;
  can_schedule: boolean;
};

export type CalendarMembersResponse = {
  members: CalendarMember[];
  timezone: CalendarTimezone;
  default_member_id: CalendarId;
};

export type EventScope = "personal" | "family" | "selected";
export type EventStatus = "confirmed" | "tentative" | "cancelled" | "deleted";
export type EventBusyMode = "busy" | "free" | "tentative";
export type EventParticipationRole =
  | "required"
  | "optional"
  | "driver"
  | "follower";
export type EventRsvpStatus = "needs_action" | "going" | "maybe" | "declined";
export type CalendarWeekday = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";
export type RecurrenceEditScope = "occurrence" | "following" | "series";

export type EventViewer = { member_id: CalendarId };
export type EventParticipant = {
  member_id: CalendarId;
  role: EventParticipationRole;
  response: EventRsvpStatus;
  response_comment?: string;
};
export type GuestParticipant = {
  id: CalendarId;
  display_name: string;
  role: "required" | "optional";
  response: EventRsvpStatus;
};

export type EventTransportLeg = {
  id: CalendarId;
  driver_member_id: CalendarId;
  kind: "dropoff" | "pickup" | "round_trip" | "other";
  start: CalendarLocalDateTime;
  end: CalendarLocalDateTime;
  timezone: CalendarTimezone;
  offset_choice?: "earlier" | "later";
  resource_ids: CalendarId[];
};

export type CalendarReminderChannel = "in_app" | "browser_push" | "native_push";

export type CalendarReminderRule = {
  id?: CalendarId;
  kind: "none" | "at_start" | "offset" | "local_time" | "time_to_leave";
  amount?: number;
  unit?: "minutes" | "hours" | "days" | "weeks";
  local_time?: string;
  channels: CalendarReminderChannel[];
};

export type CalendarRecurrenceRule = {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  weekdays: CalendarWeekday[];
  month_days: number[];
  ordinal_weekday?: {
    ordinal: 1 | 2 | 3 | 4 | -1;
    weekday: CalendarWeekday;
  };
  months: number[];
  end:
    | { kind: "never" }
    | { kind: "on_date"; date: CalendarDate }
    | { kind: "after_count"; count: number };
  nonexistent_time: "skip";
  ambiguous_time: "earlier" | "later";
  short_month: "skip" | "last_day";
  leap_day: "leap_years_only" | "feb_28" | "mar_1";
  excluded_dates: CalendarDate[];
  additional_dates: CalendarDate[];
};

export type TimedEventTime = {
  all_day: false;
  start: CalendarLocalDateTime;
  end: CalendarLocalDateTime;
  timezone: CalendarTimezone;
  start_offset_choice?: "earlier" | "later";
  end_offset_choice?: "earlier" | "later";
};

export type AllDayEventTime = {
  all_day: true;
  start: CalendarDate;
  end: CalendarDate;
  timezone: CalendarTimezone;
};

export type EventTime = TimedEventTime | AllDayEventTime;

export type CalendarAttendanceBackref = {
  child_id: CalendarId;
  date: CalendarDate;
  href: string;
  can_view: boolean;
  can_edit: boolean;
};

export type CalendarSchoolLink = {
  student_member_ids: CalendarId[];
  subject_ids: CalendarId[];
  attendance_backrefs: CalendarAttendanceBackref[];
};

export type CalendarSourceLinkKind =
  | "discovery_activity"
  | "recipe"
  | "chore_reservation"
  | "family_date";

export type CalendarSourceLink = {
  kind: CalendarSourceLinkKind;
  source_id: CalendarId;
  label: string;
  href?: string;
};

export type CalendarSourceOptionKind =
  | "discovery_activity"
  | "chore_reservation";

export type CalendarSourceOptionsRequest = {
  kind: CalendarSourceOptionKind;
  selected_child_member_ids: CalendarId[];
};

export type CalendarSourceOption = {
  kind: CalendarSourceOptionKind;
  source_id: CalendarId;
  title: string;
};

export type CalendarSourceOptionsResponse = {
  kind: CalendarSourceOptionKind;
  options: CalendarSourceOption[];
};

export type CalendarResourceReservation = {
  resource_id: CalendarId;
  start: CalendarLocalDateTime;
  end: CalendarLocalDateTime;
  timezone: CalendarTimezone;
};

export type CalendarEventAction =
  | "view"
  | "update"
  | "delete"
  | "restore"
  | "duplicate"
  | "cancel"
  | "rsvp"
  | "request_change"
  | "manage_school_link"
  | "manage_display"
  | "export";

export type CalendarEvent = {
  id: CalendarId;
  version: number;
  created_by_member_id: CalendarId;
  organizer_member_id: CalendarId;
  scope: EventScope;
  title: string;
  description?: string;
  private_notes?: string;
  place?: string;
  directions_url?: string;
  meeting_url?: string;
  color?: string;
  tags: string[];
  status: EventStatus;
  busy_mode: EventBusyMode;
  time: EventTime;
  recurrence: CalendarRecurrenceRule | null;
  viewers: EventViewer[];
  participants: EventParticipant[];
  guests: GuestParticipant[];
  transport_legs: EventTransportLeg[];
  resource_reservations: CalendarResourceReservation[];
  reminder_rules?: CalendarReminderRule[];
  screen_publication: {
    mode: "hidden" | "title" | "safe_label";
    safe_label?: string;
  };
  school_link?: CalendarSchoolLink;
  source_links: CalendarSourceLink[];
  deleted_at: CalendarInstant | null;
  recoverable_until: CalendarInstant | null;
  allowed_actions: CalendarEventAction[];
};

export type CalendarOccurrence = {
  event_id: CalendarId;
  event_version: number;
  original_occurrence_key: string;
  original_start_local: CalendarLocalDateTime | CalendarDate;
  display_start: CalendarLocalDateTime | CalendarDate;
  display_end: CalendarLocalDateTime | CalendarDate;
  display_start_date: CalendarDate;
  display_end_date_exclusive: CalendarDate;
  timezone: CalendarTimezone;
  all_day: boolean;
  title: string;
  scope: EventScope;
  status: EventStatus;
  busy_mode: EventBusyMode;
  color?: string;
  tags: string[];
  participant_member_ids: CalendarId[];
  viewer_member_ids: CalendarId[];
  driver_member_ids: CalendarId[];
  has_conflict: boolean;
  source_kinds: Array<"event" | "chore" | "attendance" | "birthday">;
  school_link?: CalendarSchoolLink;
  allowed_actions: CalendarEventAction[];
};
