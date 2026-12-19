import type {
  CalendarEvent,
  CalendarMember,
  CalendarRecurrenceRule,
  CalendarReminderRule,
  CalendarResourceReservation,
  CalendarSourceLinkKind,
  EventBusyMode,
  EventParticipationRole,
  EventScope,
  EventTime,
  EventTransportLeg,
  EventWrite,
  RecurrenceEditScope,
} from "@family-manager/family-api/models";

import type { CalendarEditorSeed } from "./CalendarEventEditor";

export { audienceSummary } from "./editorAudience";

export type DraftParticipant = {
  memberId: string;
  role: EventParticipationRole;
};

export type DraftGuest = {
  name: string;
  role: "required" | "optional";
};

export type CalendarEditorDraft = {
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  timezone: string;
  startOffsetChoice?: "earlier" | "later";
  endOffsetChoice?: "earlier" | "later";
  scope: EventScope;
  viewerMemberIds: string[];
  participants: DraftParticipant[];
  guests: DraftGuest[];
  description: string;
  privateNotes: string;
  place: string;
  directionsUrl: string;
  meetingUrl: string;
  color: string;
  tagsText: string;
  busyMode: EventBusyMode;
  recurrence: CalendarRecurrenceRule | null;
  transportLegs: Array<Omit<EventTransportLeg, "id">>;
  resourceReservations: CalendarResourceReservation[];
  reminderRules: CalendarReminderRule[];
  privateFieldsAvailable: boolean;
  screenPublication: {
    mode: "hidden" | "title" | "safe_label";
    safeLabel: string;
  };
  schoolEnabled: boolean;
  schoolStudentMemberIds: string[];
  schoolSubjectIds: string[];
  sourceLinks: Array<{ kind: CalendarSourceLinkKind; source_id: string }>;
  editScope: RecurrenceEditScope;
  requesterNote: string;
  needsRide: boolean;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;
const ZONE = /^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+)$/;
const SAFE_URL = /^https?:\/\//i;

export function defaultRecurrence(date: string): CalendarRecurrenceRule {
  const weekday = weekdayForDate(date);
  return {
    frequency: "weekly",
    interval: 1,
    weekdays: [weekday],
    month_days: [],
    months: [],
    end: { kind: "never" },
    nonexistent_time: "skip",
    ambiguous_time: "earlier",
    short_month: "skip",
    leap_day: "leap_years_only",
    excluded_dates: [],
    additional_dates: [],
  };
}

export function draftFromSeed(
  seed: CalendarEditorSeed,
  timezone: string,
  members: CalendarMember[],
): CalendarEditorDraft {
  const start = seed.startLocal ?? `${seed.date}T09:00`;
  const end = seed.endLocal ?? addMinutes(start, 60);
  const self = members.find((member) => member.is_self && member.can_schedule);
  const viewerMemberIds = unique(
    seed.memberIds?.length ? seed.memberIds : self ? [self.id] : [],
  );
  return {
    title: "",
    allDay: seed.allDay ?? false,
    start: seed.allDay ? seed.date : start,
    end: seed.allDay ? addDays(seed.date, 1) : end,
    timezone,
    scope: self?.kind === "child" ? "personal" : "selected",
    viewerMemberIds,
    participants: viewerMemberIds.map((memberId) => ({
      memberId,
      role: "required",
    })),
    guests: [],
    description: "",
    privateNotes: "",
    place: "",
    directionsUrl: "",
    meetingUrl: "",
    color: "",
    tagsText: "",
    busyMode: "busy",
    recurrence: null,
    transportLegs: [],
    resourceReservations: [],
    reminderRules: [
      { kind: "offset", amount: 15, unit: "minutes", channels: ["in_app"] },
    ],
    privateFieldsAvailable: true,
    screenPublication: { mode: "hidden", safeLabel: "" },
    schoolEnabled: (seed.attendanceStudentMemberIds?.length ?? 0) > 0,
    schoolStudentMemberIds: unique(seed.attendanceStudentMemberIds ?? []),
    schoolSubjectIds: [],
    sourceLinks: [],
    editScope: "occurrence",
    requesterNote: "",
    needsRide: false,
  };
}

export function draftFromEvent(
  event: CalendarEvent,
  originalOccurrenceKey?: string,
): CalendarEditorDraft {
  const time = event.time;
  return {
    title: event.title,
    allDay: time.all_day,
    start: time.start,
    end: time.end,
    timezone: time.timezone,
    startOffsetChoice: time.all_day ? undefined : time.start_offset_choice,
    endOffsetChoice: time.all_day ? undefined : time.end_offset_choice,
    scope: event.scope,
    viewerMemberIds: event.viewers.map(({ member_id }) => member_id),
    participants: event.participants.map(({ member_id, role }) => ({
      memberId: member_id,
      role,
    })),
    guests: event.guests.map(({ display_name, role }) => ({
      name: display_name,
      role,
    })),
    description: event.description ?? "",
    privateNotes: event.private_notes ?? "",
    place: event.place ?? "",
    directionsUrl: event.directions_url ?? "",
    meetingUrl: event.meeting_url ?? "",
    color: event.color ?? "",
    tagsText: event.tags.join(", "),
    busyMode: event.busy_mode,
    recurrence: event.recurrence,
    transportLegs: event.transport_legs.map(({ id: _id, ...leg }) => leg),
    resourceReservations: event.resource_reservations,
    reminderRules: event.reminder_rules ?? [],
    privateFieldsAvailable: event.reminder_rules !== undefined,
    screenPublication: {
      mode: event.screen_publication.mode,
      safeLabel: event.screen_publication.safe_label ?? "",
    },
    schoolEnabled: event.school_link !== undefined,
    schoolStudentMemberIds: event.school_link?.student_member_ids ?? [],
    schoolSubjectIds: event.school_link?.subject_ids ?? [],
    sourceLinks: event.source_links.map(({ kind, source_id }) => ({
      kind,
      source_id,
    })),
    editScope:
      event.recurrence && originalOccurrenceKey ? "occurrence" : "series",
    requesterNote: "",
    needsRide: event.transport_legs.length > 0,
  };
}

export function eventTimeFromDraft(draft: CalendarEditorDraft): EventTime {
  if (draft.allDay) {
    return {
      all_day: true,
      start: draft.start,
      end: draft.end,
      timezone: draft.timezone.trim(),
    };
  }
  return {
    all_day: false,
    start: draft.start,
    end: draft.end,
    timezone: draft.timezone.trim(),
    ...(draft.startOffsetChoice
      ? { start_offset_choice: draft.startOffsetChoice }
      : {}),
    ...(draft.endOffsetChoice
      ? { end_offset_choice: draft.endOffsetChoice }
      : {}),
  };
}

export function eventWriteFromDraft(draft: CalendarEditorDraft): EventWrite {
  const viewerIds =
    draft.scope === "selected" ? unique(draft.viewerMemberIds) : [];
  const participants = uniqueBy(
    draft.participants,
    (participant) => participant.memberId,
  ).map(({ memberId, role }) => ({ member_id: memberId, role }));
  return {
    title: draft.title.trim(),
    scope: draft.scope,
    time: eventTimeFromDraft(draft),
    viewer_member_ids: viewerIds,
    participants,
    guests: draft.guests
      .filter(({ name }) => name.trim().length > 0)
      .map(({ name, role }) => ({ display_name: name.trim(), role })),
    ...optionalText("description", draft.description),
    ...optionalText("private_notes", draft.privateNotes),
    ...optionalText("place", draft.place),
    ...optionalText("directions_url", draft.directionsUrl),
    ...optionalText("meeting_url", draft.meetingUrl),
    ...optionalText("color", draft.color),
    tags: unique(
      draft.tagsText
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
    busy_mode: draft.busyMode,
    recurrence: draft.recurrence,
    transport_legs: draft.transportLegs,
    resource_reservations: draft.resourceReservations.map(
      ({ resource_id }) => ({
        resource_id,
        start: timedLocal(draft.start),
        end: timedLocal(draft.end),
        timezone: draft.timezone.trim(),
      }),
    ),
    reminder_rules: draft.reminderRules.slice(0, 5),
    screen_publication: {
      mode: draft.screenPublication.mode,
      ...(draft.screenPublication.mode === "safe_label" &&
      draft.screenPublication.safeLabel.trim()
        ? { safe_label: draft.screenPublication.safeLabel.trim() }
        : {}),
    },
    school_link: draft.schoolEnabled
      ? {
          student_member_ids: unique(draft.schoolStudentMemberIds),
          subject_ids: unique(draft.schoolSubjectIds),
        }
      : null,
    source_links: draft.sourceLinks,
  };
}

export type EditorValidation = {
  valid: boolean;
  fieldErrors: Record<string, string>;
  message?: string;
};

export function validateDraft(draft: CalendarEditorDraft): EditorValidation {
  const fieldErrors: Record<string, string> = {};
  if (!draft.title.trim()) fieldErrors.title = "Enter a title.";
  else if (draft.title.trim().length > 160)
    fieldErrors.title = "Keep the title to 160 characters.";
  const pattern = draft.allDay ? DATE : LOCAL;
  if (!pattern.test(draft.start))
    fieldErrors.start = draft.allDay
      ? "Use YYYY-MM-DD."
      : "Use YYYY-MM-DDTHH:mm.";
  if (!pattern.test(draft.end))
    fieldErrors.end = draft.allDay
      ? "Use YYYY-MM-DD."
      : "Use YYYY-MM-DDTHH:mm.";
  if (!fieldErrors.start && !validLocalValue(draft.start, draft.allDay))
    fieldErrors.start = "Enter a real local date and time.";
  if (!fieldErrors.end && !validLocalValue(draft.end, draft.allDay))
    fieldErrors.end = "Enter a real local date and time.";
  if (!fieldErrors.start && !fieldErrors.end && draft.end <= draft.start)
    fieldErrors.end = draft.allDay
      ? "End date must be after the start date. All-day ends are exclusive."
      : "End time must be after the start time.";
  if (
    !ZONE.test(draft.timezone.trim()) ||
    !validTimezone(draft.timezone.trim())
  )
    fieldErrors.timezone = "Enter an IANA time zone, such as Europe/Berlin.";
  if (draft.scope === "selected" && draft.viewerMemberIds.length === 0)
    fieldErrors.viewers = "Choose at least one person who can see this event.";
  if (draft.schoolEnabled && draft.schoolStudentMemberIds.length === 0)
    fieldErrors.school = "Choose at least one participating student.";
  if (
    draft.schoolEnabled &&
    draft.schoolStudentMemberIds.some(
      (id) =>
        !draft.participants.some((participant) => participant.memberId === id),
    )
  )
    fieldErrors.school = "Each student must also be an event participant.";
  for (const [field, value] of [
    ["directionsUrl", draft.directionsUrl],
    ["meetingUrl", draft.meetingUrl],
  ] as const) {
    if (value.trim() && !SAFE_URL.test(value.trim()))
      fieldErrors[field] = "Use a full http:// or https:// link.";
  }
  if (
    draft.screenPublication.mode === "safe_label" &&
    !draft.screenPublication.safeLabel.trim()
  )
    fieldErrors.screen = "Enter the safe label shown on shared displays.";
  if (draft.reminderRules.length > 5)
    fieldErrors.reminders = "Use no more than five reminders.";
  else if (
    draft.reminderRules.some(
      (rule) => rule.kind !== "none" && rule.channels.length === 0,
    )
  )
    fieldErrors.reminders =
      "Choose at least one channel for each active reminder.";
  if (draft.color.trim() && !/^#[0-9a-f]{6}$/i.test(draft.color.trim()))
    fieldErrors.color = "Use a six-digit color such as #4f7c70.";
  const invalidTravel = draft.transportLegs.some(
    (leg) =>
      !LOCAL.test(leg.start) || !LOCAL.test(leg.end) || leg.end <= leg.start,
  );
  if (invalidTravel)
    fieldErrors.travel = "Each travel leg needs a valid start before its end.";
  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    message:
      Object.keys(fieldErrors).length > 0
        ? "Check the highlighted details before saving."
        : undefined,
  };
}

export function durationMinutes(draft: CalendarEditorDraft): number {
  if (draft.allDay)
    return Math.max(1, daysBetween(draft.start, draft.end)) * 1440;
  const start = Date.parse(`${draft.start}:00Z`);
  const end = Date.parse(`${draft.end}:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    return 60;
  return Math.max(1, Math.round((end - start) / 60000));
}

export function datePart(value: string): string {
  return value.slice(0, 10);
}

export function timePart(value: string): string {
  return value.length > 10 ? value.slice(11, 16) : "00:00";
}

export function localRangeLabel(start: string, end: string): string {
  if (start.slice(0, 10) === end.slice(0, 10))
    return `${timePart(start)}–${timePart(end)}`;
  return `${start.replace("T", " ")} – ${end.replace("T", " ")}`;
}

export function stableDraftKey(draft: CalendarEditorDraft): string {
  return JSON.stringify(eventWriteFromDraft(draft));
}

export function newOperationId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === "function")
    return randomUUID.call(globalThis.crypto);
  return `calendar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function optionalText<K extends string>(
  key: K,
  value: string,
): { [P in K]?: string } {
  const trimmed = value.trim();
  return trimmed ? ({ [key]: trimmed } as { [P in K]: string }) : {};
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function uniqueBy<T>(values: T[], key: (value: T) => string): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const id = key(value);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function weekdayForDate(
  date: string,
): CalendarRecurrenceRule["weekdays"][number] {
  const weekdays = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return weekdays[day] ?? "MO";
}

function addMinutes(value: string, minutes: number): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const date = new Date(`${match[1]}T${match[2]}:${match[3]}:00Z`);
  date.setUTCMinutes(date.getUTCMinutes() + minutes);
  return date.toISOString().slice(0, 16);
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string): number {
  const first = Date.parse(`${start}T12:00:00Z`);
  const last = Date.parse(`${end}T12:00:00Z`);
  return Math.round((last - first) / 86400000);
}

function timedLocal(value: string): string {
  return value.includes("T") ? value : `${value}T00:00`;
}

function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function validLocalValue(value: string, allDay: boolean): boolean {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return false;
  if (allDay) return match[4] === undefined;
  return (
    Number(match[4]) <= 23 &&
    Number(match[5]) <= 59 &&
    Number(match[6] ?? 0) <= 59
  );
}
