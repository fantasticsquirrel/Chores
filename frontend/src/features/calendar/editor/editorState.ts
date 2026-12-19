import type {
  EventWrite,
  ParticipationRole,
  RecurrenceRule,
  ReminderRule,
  ResourceReservation,
  SourceLink,
  TransportLeg,
  Weekday,
} from "@family-manager/family-api";

import type { CalendarEditorContext } from "./types";

export const WEEKDAYS: Weekday[] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  MO: "Mon",
  TU: "Tue",
  WE: "Wed",
  TH: "Thu",
  FR: "Fri",
  SA: "Sat",
  SU: "Sun",
};

export type GuestDraft = {
  key: string;
  display_name: string;
  role: "required" | "optional";
};

export type TransportDraft = Omit<TransportLeg, "id"> & { key: string };
export type ResourceDraft = ResourceReservation & { key: string };
export type ReminderDraft = ReminderRule & { key: string };
export type SourceDraft = Pick<SourceLink, "kind" | "source_id"> & {
  key: string;
  label?: string;
};

export type EditorState = {
  title: string;
  allDay: boolean;
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
  timezone: string;
  startOffsetChoice: "earlier" | "later";
  endOffsetChoice: "earlier" | "later";
  scope: EventWrite["scope"];
  viewers: string[];
  participantRoles: Record<string, ParticipationRole | "">;
  guests: GuestDraft[];
  description: string;
  privateNotes: string;
  place: string;
  directionsUrl: string;
  meetingUrl: string;
  color: string;
  tags: string;
  busyMode: EventWrite["busy_mode"];
  recurrenceEnabled: boolean;
  recurrence: RecurrenceRule;
  transportLegs: TransportDraft[];
  resourceReservations: ResourceDraft[];
  reminders: ReminderDraft[];
  screenMode: EventWrite["screen_publication"]["mode"];
  screenSafeLabel: string;
  schoolEnabled: boolean;
  schoolStudents: string[];
  schoolSubjects: string[];
  schoolTouched: boolean;
  sourceLinks: SourceDraft[];
  bufferBefore: number;
  bufferAfter: number;
  searchStart: string;
  searchEnd: string;
  earliestTime: string;
  latestTime: string;
  preferredWeekdays: Weekday[];
  editScope: "occurrence" | "following" | "series" | "";
};

let draftSequence = 0;
export function draftKey(prefix: string): string {
  draftSequence += 1;
  return `${prefix}-${draftSequence}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function addCalendarDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days, 12));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function addMinutesToLocal(value: string, minutes: number): string {
  const [datePart, timePart = "00:00"] = value.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute] = timePart.split(":").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute + minutes));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function localParts(
  value: string | undefined,
  fallbackDate: string,
): [string, string] {
  if (!value) return [fallbackDate, "09:00"];
  const [date, time = "09:00"] = value.split("T");
  return [date, time.slice(0, 5)];
}

export function defaultRecurrence(): RecurrenceRule {
  return {
    frequency: "weekly",
    interval: 1,
    weekdays: [],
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

function occurrenceLocalValues(context: CalendarEditorContext): {
  start?: string;
  end?: string;
} {
  if (context.mode !== "edit" || !context.occurrence) return {};
  return {
    start: context.occurrence.display_start,
    end: context.occurrence.display_end,
  };
}

export function createInitialState(
  context: CalendarEditorContext,
): EditorState {
  const existing = context.event;
  const occurrence = occurrenceLocalValues(context);
  const existingTime = existing?.time;
  const allDay = existingTime?.all_day ?? false;
  const rawStart =
    occurrence.start ?? context.initial_start_local ?? existingTime?.start;
  const [startDate, startTime] = localParts(rawStart, context.initial_date);
  const defaultEnd = addMinutesToLocal(`${startDate}T${startTime}`, 60);
  const rawEnd =
    occurrence.end ??
    context.initial_end_local ??
    existingTime?.end ??
    defaultEnd;
  const [endDate, endTime] = localParts(rawEnd, startDate);
  const self = context.members.find(
    (member) => member.is_self && member.can_schedule,
  );
  const preselected = context.preselected_member_ids.filter((id) =>
    context.members.some((member) => member.id === id && member.can_schedule),
  );
  const defaultPeople =
    context.actor_kind === "child" && self ? [self.id] : preselected;
  const participantRoles: EditorState["participantRoles"] = {};
  context.members.forEach((member) => {
    participantRoles[member.id] =
      existing?.participants.find(
        (participant) => participant.member_id === member.id,
      )?.role ??
      (!existing && defaultPeople.includes(member.id) ? "required" : "");
  });
  const recurrence = existing?.recurrence ?? defaultRecurrence();
  const timezone = existingTime?.timezone ?? context.timezone;

  return {
    title:
      context.mode === "duplicate"
        ? `${existing?.title ?? ""} copy`
        : (existing?.title ?? ""),
    allDay,
    startDate,
    endDate: allDay ? endDate : endDate,
    startTime,
    endTime,
    timezone,
    startOffsetChoice:
      (!existingTime?.all_day && existingTime?.start_offset_choice) ||
      "earlier",
    endOffsetChoice:
      (!existingTime?.all_day && existingTime?.end_offset_choice) || "earlier",
    scope:
      existing?.scope ??
      (context.actor_kind === "child" ? "personal" : "selected"),
    viewers:
      existing?.viewers.map(({ member_id }) => member_id) ??
      (context.actor_kind === "child" && self ? [self.id] : preselected),
    participantRoles,
    guests:
      existing?.guests.map((guest) => ({
        key: draftKey("guest"),
        display_name: guest.display_name,
        role: guest.role,
      })) ?? [],
    description: existing?.description ?? "",
    privateNotes:
      context.mode === "duplicate" ? "" : (existing?.private_notes ?? ""),
    place: existing?.place ?? "",
    directionsUrl:
      context.mode === "duplicate" ? "" : (existing?.directions_url ?? ""),
    meetingUrl:
      context.mode === "duplicate" ? "" : (existing?.meeting_url ?? ""),
    color: existing?.color ?? "",
    tags: existing?.tags.join(", ") ?? "",
    busyMode: existing?.busy_mode ?? "busy",
    recurrenceEnabled: existing?.recurrence != null,
    recurrence,
    transportLegs:
      existing?.transport_legs.map((leg) => ({
        key: draftKey("transport"),
        driver_member_id: leg.driver_member_id,
        kind: leg.kind,
        start: leg.start,
        end: leg.end,
        timezone: leg.timezone,
        ...(leg.offset_choice ? { offset_choice: leg.offset_choice } : {}),
        resource_ids: leg.resource_ids,
      })) ?? [],
    resourceReservations:
      existing?.resource_reservations.map((reservation) => ({
        ...reservation,
        key: draftKey("resource"),
      })) ?? [],
    reminders:
      context.mode === "duplicate"
        ? []
        : (existing?.reminder_rules?.map((rule) => ({
            key: draftKey("reminder"),
            kind: rule.kind,
            ...(rule.amount !== undefined ? { amount: rule.amount } : {}),
            ...(rule.unit !== undefined ? { unit: rule.unit } : {}),
            ...(rule.local_time !== undefined
              ? { local_time: rule.local_time }
              : {}),
            channels: rule.channels,
          })) ?? []),
    screenMode:
      context.mode === "duplicate"
        ? "hidden"
        : (existing?.screen_publication.mode ?? "hidden"),
    screenSafeLabel:
      context.mode === "duplicate"
        ? ""
        : (existing?.screen_publication.safe_label ?? ""),
    schoolEnabled:
      context.mode !== "duplicate" && existing?.school_link !== undefined,
    schoolStudents:
      context.mode === "duplicate"
        ? []
        : (existing?.school_link?.student_member_ids ?? []),
    schoolSubjects:
      context.mode === "duplicate"
        ? []
        : (existing?.school_link?.subject_ids ?? []),
    schoolTouched: false,
    sourceLinks:
      context.mode === "duplicate"
        ? []
        : (existing?.source_links.map((link) => ({
            key: draftKey("source"),
            kind: link.kind,
            source_id: link.source_id,
            label: link.label,
          })) ?? []),
    bufferBefore: 0,
    bufferAfter: 0,
    searchStart: startDate,
    searchEnd: addCalendarDays(startDate, 1),
    earliestTime: "07:00",
    latestTime: "21:00",
    preferredWeekdays: [],
    editScope: existing?.recurrence ? "" : "series",
  };
}

export function eventTimeFromState(state: EditorState): EventWrite["time"] {
  if (state.allDay) {
    return {
      all_day: true,
      start: state.startDate,
      end: state.endDate,
      timezone: state.timezone,
    };
  }
  return {
    all_day: false,
    start: `${state.startDate}T${state.startTime}`,
    end: `${state.endDate}T${state.endTime}`,
    timezone: state.timezone,
    ...(state.startOffsetChoice === "later"
      ? { start_offset_choice: "later" as const }
      : {}),
    ...(state.endOffsetChoice === "later"
      ? { end_offset_choice: "later" as const }
      : {}),
  };
}

function nonEmpty(value: string): string | undefined {
  const clean = value.trim();
  return clean.length > 0 ? clean : undefined;
}

function csv(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function eventWriteFromState(
  state: EditorState,
  context: CalendarEditorContext,
  canManageSchoolLink = Boolean(
    context.event?.allowed_actions.includes("manage_school_link"),
  ),
): EventWrite {
  const participants = context.members.flatMap((member) => {
    const role = state.participantRoles[member.id];
    return role ? [{ member_id: member.id, role }] : [];
  });
  const event: EventWrite = {
    title: state.title.trim(),
    scope: state.scope,
    time: eventTimeFromState(state),
    viewer_member_ids: state.scope === "selected" ? state.viewers : [],
    participants,
    guests: state.guests
      .filter((guest) => guest.display_name.trim())
      .map(({ display_name, role }) => ({
        display_name: display_name.trim(),
        role,
      })),
    tags: csv(state.tags),
    busy_mode: state.busyMode,
    recurrence: state.recurrenceEnabled ? state.recurrence : null,
    transport_legs: state.transportLegs.map((leg) => ({
      driver_member_id: leg.driver_member_id,
      kind: leg.kind,
      start: leg.start,
      end: leg.end,
      timezone: leg.timezone,
      ...(leg.offset_choice ? { offset_choice: leg.offset_choice } : {}),
      resource_ids: leg.resource_ids,
    })),
    resource_reservations: state.resourceReservations.map((reservation) => ({
      resource_id: reservation.resource_id,
      start: state.allDay
        ? `${state.startDate}T00:00`
        : `${state.startDate}T${state.startTime}`,
      end: state.allDay
        ? `${state.endDate}T00:00`
        : `${state.endDate}T${state.endTime}`,
      timezone: state.timezone,
    })),
    reminder_rules: state.reminders.map((reminder) => ({
      kind: reminder.kind,
      ...(reminder.amount !== undefined ? { amount: reminder.amount } : {}),
      ...(reminder.unit !== undefined ? { unit: reminder.unit } : {}),
      ...(reminder.local_time !== undefined
        ? { local_time: reminder.local_time }
        : {}),
      channels: reminder.channels,
    })),
    screen_publication:
      state.screenMode === "safe_label"
        ? { mode: "safe_label", safe_label: state.screenSafeLabel.trim() }
        : { mode: state.screenMode },
    source_links: state.sourceLinks
      .filter((source) => source.source_id.trim())
      .map((source) => ({
        kind: source.kind,
        source_id: source.source_id.trim(),
      })),
  };
  const optional = {
    description: nonEmpty(state.description),
    private_notes: nonEmpty(state.privateNotes),
    place: nonEmpty(state.place),
    directions_url: nonEmpty(state.directionsUrl),
    meeting_url: nonEmpty(state.meetingUrl),
    color: nonEmpty(state.color),
  };
  Object.entries(optional).forEach(([key, value]) => {
    if (value !== undefined) Object.assign(event, { [key]: value });
  });
  if (context.event?.organizer_member_id) {
    event.organizer_member_id = context.event.organizer_member_id;
  }
  if (
    canManageSchoolLink &&
    state.schoolEnabled &&
    (context.mode === "create" || state.schoolTouched)
  ) {
    event.school_link = {
      student_member_ids: state.schoolStudents,
      subject_ids: state.schoolSubjects,
    };
  } else if (
    canManageSchoolLink &&
    context.mode === "edit" &&
    context.event?.school_link !== undefined &&
    state.schoolTouched
  ) {
    event.school_link = null;
  }
  return event;
}

export function editorIdentity(context: CalendarEditorContext): string {
  return [
    context.mode,
    context.event?.id ?? "new",
    context.event?.version ?? "0",
    context.occurrence?.original_occurrence_key ?? "base",
    context.initial_date,
  ].join(":");
}
