import type {
  CalendarEvent,
  CalendarMember,
  CalendarOccurrence,
  CalendarViewMode,
  EventWrite,
} from "@family-manager/family-api";

import { proposalRoster } from "./calendarEventProposal";

import {
  addCalendarDays,
  formatCalendarDay,
  startOfCalendarWeek,
  type CalendarWeekStart,
} from "./calendarDate";

export const CALENDAR_VIEW_MODES: CalendarViewMode[] = [
  "today",
  "day",
  "week",
  "month",
  "agenda",
];

export function calendarOperationId(prefix: string): string {
  return `${prefix}-${typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

export function initialCalendarView(role: string): CalendarViewMode {
  if (
    role === "CHILD" ||
    (typeof window !== "undefined" && window.innerWidth < 700)
  )
    return "today";
  return "week";
}

export function calendarPageTitle(
  hasSearchResults: boolean,
  mode: CalendarViewMode,
  anchor: string,
  today: string,
  weekStart: CalendarWeekStart = "SU",
): string {
  if (hasSearchResults) return "Search results";
  if (mode === "week") {
    const viewedWeek = startOfCalendarWeek(anchor, weekStart);
    if (viewedWeek === startOfCalendarWeek(today, weekStart))
      return "This week";
    return `Week of ${formatCalendarDay(viewedWeek, {
      month: "long",
      day: "numeric",
    })}`;
  }
  if (mode === "month")
    return formatCalendarDay(anchor, { month: "long", year: "numeric" });
  if (mode === "agenda") return "Agenda";
  if (anchor === today) return "Today";
  return formatCalendarDay(anchor, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

export function calendarVisiblePeriodLabel(
  start: string,
  endExclusive: string,
): string {
  const end = addCalendarDays(endExclusive, -1);
  const full = (date: string) =>
    formatCalendarDay(date, {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  return start === end ? full(start) : `${full(start)}–${full(end)}`;
}

export function calendarOccurrenceFromEvent(
  event: CalendarEvent,
): CalendarOccurrence {
  const { start, end } = event.time;
  return {
    event_id: event.id,
    event_version: event.version,
    original_occurrence_key: start,
    original_start_local: start,
    display_start: start,
    display_end: end,
    display_start_date: start.slice(0, 10),
    display_end_date_exclusive: event.time.all_day
      ? end
      : calendarDayAfter(end.slice(0, 10)),
    timezone: event.time.timezone,
    all_day: event.time.all_day,
    title: event.title,
    scope: event.scope,
    status: event.status,
    busy_mode: event.busy_mode,
    color: event.color,
    tags: event.tags,
    participant_member_ids: event.participants.map(
      ({ member_id }) => member_id,
    ),
    viewer_member_ids: event.viewers.map(({ member_id }) => member_id),
    driver_member_ids: event.transport_legs.map(
      ({ driver_member_id }) => driver_member_id,
    ),
    has_conflict: false,
    source_kinds: ["event"],
    school_link: event.school_link,
    allowed_actions: event.allowed_actions,
  };
}

export function calendarDayAfter(date: string): string {
  const value = new Date(`${date}T12:00:00`);
  value.setDate(value.getDate() + 1);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

export function calendarRequestProposal(
  event: EventWrite,
  members: CalendarMember[] = [],
  recurrenceScope?: "occurrence" | "following" | "series",
) {
  const duration_minutes = event.time.all_day
    ? undefined
    : Math.max(
        5,
        Math.round(
          (new Date(event.time.end).getTime() -
            new Date(event.time.start).getTime()) /
            60_000,
        ),
      );
  const roster = proposalRoster(members);
  const selfIds = roster.filter(({ is_self }) => is_self).map(({ id }) => id);
  const suggested_member_ids = [
    ...new Set(
      event.scope === "family"
        ? roster.map(({ id }) => id)
        : [
            ...selfIds,
            ...event.viewer_member_ids,
            ...event.participants.map(({ member_id }) => member_id),
          ],
    ),
  ];
  return {
    title: event.title,
    time: event.time,
    requested_scope: event.scope,
    suggested_member_ids,
    duration_minutes,
    public_description: event.description,
    needs_ride: event.transport_legs.length > 0,
    recurrence: recurrenceScope === "occurrence" ? null : event.recurrence,
    private_fields_present: Boolean(
      event.private_notes?.trim() ||
      event.directions_url?.trim() ||
      event.meeting_url?.trim(),
    ),
  };
}

export function calendarChildPersonalWrite(
  event: EventWrite,
  members: CalendarMember[],
): EventWrite {
  const personal: EventWrite = {
    ...event,
    scope: "personal",
    viewer_member_ids: [],
    participants: event.participants.filter(({ member_id }) =>
      members.some((member) => member.id === member_id && member.is_self),
    ),
    transport_legs: [],
    resource_reservations: [],
    screen_publication: { mode: "hidden" },
    source_links: [],
  };
  delete personal.school_link;
  return personal;
}

export function calendarRequestRecurrenceTarget(
  event: CalendarEvent,
  occurrence: CalendarOccurrence | undefined,
  recurrenceScope: "occurrence" | "following" | "series" | undefined,
): {
  original_occurrence_key?: string;
  recurrence_scope?: "occurrence" | "following" | "series";
} {
  if (!event.recurrence || !occurrence || !recurrenceScope) return {};
  if (
    occurrence.event_id !== event.id ||
    occurrence.event_version !== event.version ||
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/.test(
      occurrence.original_occurrence_key,
    )
  )
    return {};
  return {
    original_occurrence_key: occurrence.original_occurrence_key,
    recurrence_scope: recurrenceScope,
  };
}

export function requiredCalendarRequestRecurrenceTarget(
  event: CalendarEvent,
  occurrence: CalendarOccurrence | undefined,
  recurrenceScope: "occurrence" | "following" | "series" | undefined,
): ReturnType<typeof calendarRequestRecurrenceTarget> {
  const target = calendarRequestRecurrenceTarget(
    event,
    occurrence,
    recurrenceScope,
  );
  if (event.recurrence && target.recurrence_scope === undefined) {
    throw new Error(
      "This occurrence changed. Reopen it before sending the request.",
    );
  }
  return target;
}

export function calendarRequestTargetAndProposal(
  source: CalendarEvent,
  occurrence: CalendarOccurrence | undefined,
  proposal: EventWrite,
  members: CalendarMember[],
  recurrenceScope: "occurrence" | "following" | "series" | undefined,
) {
  const target = requiredCalendarRequestRecurrenceTarget(
    source,
    occurrence,
    recurrenceScope,
  );
  return {
    ...target,
    proposal: calendarRequestProposal(
      proposal,
      members,
      target.recurrence_scope,
    ),
  };
}

export function calendarBase64Key(value: string): Uint8Array {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(
    atob((value + padding).replace(/-/g, "+").replace(/_/g, "/")),
    (character) => character.charCodeAt(0),
  );
}

export function calendarArrayBufferBase64(value: ArrayBuffer | null): string {
  if (!value) return "";
  return btoa(String.fromCharCode(...new Uint8Array(value)));
}

export function readCalendarDevicePreferences(userId: number | undefined): {
  mode: CalendarViewMode;
  anchor: string;
  weekStart: "SU" | "MO";
  timeFormat: "12h" | "24h";
} | null {
  if (!userId) return null;
  try {
    const stored = JSON.parse(
      localStorage.getItem(`family-manager.calendar.${userId}`) ?? "null",
    ) as {
      mode?: CalendarViewMode;
      anchor?: string;
      weekStart?: "SU" | "MO";
      timeFormat?: "12h" | "24h";
    } | null;
    if (
      !stored?.mode ||
      !CALENDAR_VIEW_MODES.includes(stored.mode) ||
      !stored.anchor ||
      !/^\d{4}-\d{2}-\d{2}$/.test(stored.anchor)
    )
      return null;
    return {
      mode: stored.mode,
      anchor: stored.anchor,
      weekStart: stored.weekStart ?? "SU",
      timeFormat: stored.timeFormat ?? "12h",
    };
  } catch {
    return null;
  }
}
