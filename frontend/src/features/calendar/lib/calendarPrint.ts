import type {
  CalendarExportConsentResponse,
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";

import { occurrenceSegmentLabel } from "./calendarBoard";
import { addCalendarDays, formatCalendarDay } from "./calendarDate";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ITEMS_PER_PRINT_PAGE = 12;

export type CalendarPrintInput = {
  accountKey: string;
  actorMemberId: string | null;
  actorRole: "PARENT_ADMIN" | "PARENT" | "CHILD";
  filter: CalendarFilter;
  members: CalendarMember[];
  occurrences: CalendarOccurrence[];
  range: { start: string; end: string };
  timeFormat: "12h" | "24h";
  timezone: string;
};

export type CalendarPrintDocument = {
  heading: "Family calendar" | "My calendar";
  rangeLabel: string;
  timezone: string;
  legend: string[];
  days: Array<{
    date: string;
    label: string;
    continued: boolean;
    items: Array<{ time: string; title: string }>;
  }>;
};

export class CalendarPrintAccountChangedError extends Error {}

function childFilterIsSafe(input: CalendarPrintInput): boolean {
  const { actorMemberId, filter } = input;
  return Boolean(
    actorMemberId &&
    filter.member_ids.every((id) => id === actorMemberId) &&
    filter.scopes.every((scope) => scope === "personal") &&
    !filter.include_visible_to &&
    filter.layers.length === 1 &&
    filter.layers[0] === "events" &&
    !filter.homeschool_only,
  );
}

function actorMember(input: CalendarPrintInput): CalendarMember {
  const member = input.members.find(
    ({ can_view, id, is_self, kind }) =>
      can_view &&
      id === input.actorMemberId &&
      is_self &&
      (input.actorRole === "CHILD" ? kind === "child" : kind === "parent"),
  );
  if (!member)
    throw new Error("The signed-in Calendar identity is unavailable.");
  return member;
}

function assertPrintableInput(input: CalendarPrintInput): CalendarMember {
  if (
    !DATE_PATTERN.test(input.range.start) ||
    !DATE_PATTERN.test(input.range.end) ||
    input.range.start >= input.range.end
  )
    throw new Error("The current Calendar range is invalid.");
  if (!input.timezone.trim())
    throw new Error("The current Calendar time zone is unavailable.");
  if (input.actorRole === "CHILD" && !childFilterIsSafe(input))
    throw new Error(
      "Choose only your own personal Calendar events before printing.",
    );
  return actorMember(input);
}

function printLegend(
  input: CalendarPrintInput,
  actor: CalendarMember,
): string[] {
  if (input.actorRole === "CHILD") return [actor.display_name];
  const selected = new Set(input.filter.member_ids);
  return input.members
    .filter(
      ({ active_until, can_view, id }) =>
        can_view &&
        active_until === null &&
        (selected.size === 0 || selected.has(id)),
    )
    .map(({ display_name }) => display_name);
}

function printableOccurrences(input: CalendarPrintInput): CalendarOccurrence[] {
  const seen = new Set<string>();
  const result: CalendarOccurrence[] = [];
  for (const occurrence of input.occurrences) {
    const childOwnsOccurrence =
      input.actorRole !== "CHILD" ||
      (occurrence.scope === "personal" &&
        input.actorMemberId !== null &&
        occurrence.participant_member_ids.includes(input.actorMemberId));
    if (
      occurrence.source_kinds.length !== 1 ||
      occurrence.source_kinds[0] !== "event" ||
      occurrence.status === "cancelled" ||
      occurrence.status === "deleted" ||
      !childOwnsOccurrence
    )
      continue;
    const key = `${occurrence.event_id}:${occurrence.original_occurrence_key}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(occurrence);
  }
  return result;
}

function itemTime(
  occurrence: CalendarOccurrence,
  date: string,
  input: CalendarPrintInput,
): string {
  const label = occurrenceSegmentLabel(occurrence, date, input.timeFormat);
  return occurrence.timezone === input.timezone
    ? label
    : `${label} · ${occurrence.timezone}`;
}

export function buildCalendarPrintDocument(
  input: CalendarPrintInput,
): CalendarPrintDocument {
  const actor = assertPrintableInput(input);
  const byDay = new Map<
    string,
    Array<{
      item: { time: string; title: string };
      order: string;
    }>
  >();
  for (const occurrence of printableOccurrences(input)) {
    if (
      !DATE_PATTERN.test(occurrence.display_start_date) ||
      !DATE_PATTERN.test(occurrence.display_end_date_exclusive) ||
      occurrence.display_start_date >= occurrence.display_end_date_exclusive
    )
      throw new Error("A Calendar occurrence has an invalid date span.");
    const first =
      occurrence.display_start_date < input.range.start
        ? input.range.start
        : occurrence.display_start_date;
    const end =
      occurrence.display_end_date_exclusive > input.range.end
        ? input.range.end
        : occurrence.display_end_date_exclusive;
    for (let date = first; date < end; date = addCalendarDays(date, 1)) {
      const entries = byDay.get(date) ?? [];
      entries.push({
        item: {
          time: itemTime(occurrence, date, input),
          title: occurrence.title,
        },
        order: `${occurrence.all_day ? "0" : "1"}:${occurrence.display_start}:${occurrence.title}`,
      });
      byDay.set(date, entries);
    }
  }

  const days: CalendarPrintDocument["days"] = [];
  for (const [date, entries] of [...byDay].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    entries.sort((left, right) => left.order.localeCompare(right.order));
    for (
      let offset = 0;
      offset < entries.length;
      offset += ITEMS_PER_PRINT_PAGE
    ) {
      days.push({
        date,
        label: formatCalendarDay(date, {
          day: "numeric",
          month: "long",
          weekday: "long",
          year: "numeric",
        }),
        continued: offset > 0,
        items: entries
          .slice(offset, offset + ITEMS_PER_PRINT_PAGE)
          .map(({ item }) => item),
      });
    }
  }
  return {
    heading: input.actorRole === "CHILD" ? "My calendar" : "Family calendar",
    rangeLabel: `${input.range.start} to ${input.range.end} (end exclusive)`,
    timezone: input.timezone,
    legend: printLegend(input, actor),
    days,
  };
}

export function assertCalendarPrintConsent(
  consent: CalendarExportConsentResponse,
  actor: Pick<CalendarPrintInput, "actorMemberId" | "actorRole">,
): void {
  if (actor.actorRole === "CHILD") {
    const exact =
      consent.can_manage === false &&
      consent.items.length === 1 &&
      consent.items[0]?.member_id === actor.actorMemberId &&
      consent.items[0].allowed === true;
    if (!exact)
      throw new Error(
        "Print/Save requires current child export consent for this account.",
      );
    return;
  }
  if (
    (actor.actorRole !== "PARENT" && actor.actorRole !== "PARENT_ADMIN") ||
    consent.can_manage !== true
  )
    throw new Error("Current Calendar management access is required.");
  if (
    !actor.actorMemberId ||
    !consent.actor_member_id?.trim() ||
    consent.actor_member_id !== actor.actorMemberId
  )
    throw new CalendarPrintAccountChangedError(
      "Calendar account changed. Reload Calendar and preview again.",
    );
}

export function calendarPrintSnapshotKey(input: CalendarPrintInput): string {
  return JSON.stringify({
    accountKey: input.accountKey,
    actorMemberId: input.actorMemberId,
    actorRole: input.actorRole,
    filter: input.filter,
    members: input.members.map(
      ({ id, display_name, active_until, is_self, can_view, kind }) => ({
        id,
        display_name,
        active_until,
        is_self,
        can_view,
        kind,
      }),
    ),
    occurrences: input.occurrences.map((occurrence) => ({
      event_id: occurrence.event_id,
      event_version: occurrence.event_version,
      original_occurrence_key: occurrence.original_occurrence_key,
      display_start: occurrence.display_start,
      display_end: occurrence.display_end,
      display_start_date: occurrence.display_start_date,
      display_end_date_exclusive: occurrence.display_end_date_exclusive,
      timezone: occurrence.timezone,
      all_day: occurrence.all_day,
      title: occurrence.title,
      scope: occurrence.scope,
      status: occurrence.status,
      participant_member_ids: occurrence.participant_member_ids,
      source_kinds: occurrence.source_kinds,
    })),
    range: input.range,
    timeFormat: input.timeFormat,
    timezone: input.timezone,
  });
}
