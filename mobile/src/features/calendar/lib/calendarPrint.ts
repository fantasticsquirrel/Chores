import type {
  CalendarExportConsentResponse,
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
  CalendarTimeFormat,
} from "@family-manager/family-api/models/calendar";

import {
  addCalendarDays,
  calendarOccurrenceSpan,
  formatOccurrenceTimeForDate,
} from "./calendarPresentation";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ITEMS_PER_PRINT_PAGE = 12;

export type CalendarPrintInput = {
  actorMemberId: string | null;
  actorRole: "PARENT_ADMIN" | "PARENT" | "CHILD";
  filter: CalendarFilter;
  members: CalendarMember[];
  occurrences: CalendarOccurrence[];
  range: { start: string; end: string };
  timeFormat: CalendarTimeFormat;
  timezone: string;
};

export type CalendarPrintDocument = {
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

function isChildSafeFilter(input: CalendarPrintInput): boolean {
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

function assertPrintableInput(input: CalendarPrintInput): void {
  if (
    !DATE_PATTERN.test(input.range.start) ||
    !DATE_PATTERN.test(input.range.end) ||
    input.range.start >= input.range.end
  )
    throw new Error("The current Calendar range is invalid.");
  if (!input.timezone.trim())
    throw new Error("The current Calendar time zone is unavailable.");
  if (input.actorRole === "CHILD" && !isChildSafeFilter(input))
    throw new Error(
      "Choose only your own personal Calendar events before printing.",
    );
}

function printLegend(input: CalendarPrintInput): string[] {
  if (input.actorRole === "CHILD") {
    const self = input.members.find(
      (member) =>
        member.id === input.actorMemberId &&
        member.kind === "child" &&
        member.is_self &&
        member.can_view,
    );
    if (!self)
      throw new Error("The current child Calendar identity is unavailable.");
    return [self.display_name];
  }
  const selected = new Set(input.filter.member_ids);
  return input.members
    .filter(
      (member) =>
        member.can_view &&
        member.active_until === null &&
        (selected.size === 0 || selected.has(member.id)),
    )
    .map(({ display_name }) => display_name);
}

function calendarDateLabel(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    weekday: "long",
    year: "numeric",
  }).format(new Date(`${value}T12:00:00.000Z`));
}

function printableOccurrences(input: CalendarPrintInput): CalendarOccurrence[] {
  const seen = new Set<string>();
  const result: CalendarOccurrence[] = [];
  for (const occurrence of input.occurrences) {
    if (
      occurrence.source_kinds.length !== 1 ||
      occurrence.source_kinds[0] !== "event" ||
      occurrence.status === "cancelled" ||
      occurrence.status === "deleted" ||
      (input.actorRole === "CHILD" && occurrence.scope !== "personal")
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
  if (occurrence.all_day) {
    const span = calendarOccurrenceSpan(occurrence, date);
    if (span === "start") return "All day · starts";
    if (span === "middle") return "All day · continues";
    if (span === "end") return "All day · ends";
    return "All day";
  }
  const time = formatOccurrenceTimeForDate(
    occurrence,
    date,
    input.timeFormat,
  );
  return occurrence.timezone !== input.timezone
    ? `${time} · ${occurrence.timezone}`
    : time;
}

export function buildCalendarPrintDocument(
  input: CalendarPrintInput,
): CalendarPrintDocument {
  assertPrintableInput(input);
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
      if (calendarOccurrenceSpan(occurrence, date) === null) continue;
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
    for (let offset = 0; offset < entries.length; offset += ITEMS_PER_PRINT_PAGE) {
      days.push({
        date,
        label: calendarDateLabel(date),
        continued: offset > 0,
        items: entries
          .slice(offset, offset + ITEMS_PER_PRINT_PAGE)
          .map(({ item }) => item),
      });
    }
  }
  return {
    rangeLabel: `${input.range.start} to ${input.range.end} (end exclusive)`,
    timezone: input.timezone,
    legend: printLegend(input),
    days,
  };
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!,
  );
}

export function buildCalendarPrintHtml(
  document: CalendarPrintDocument,
): string {
  const people = document.legend.length
    ? document.legend.join(", ")
    : "No selected people";
  const days = document.days.length
    ? document.days
        .map(
          (day) => `<section class="day${day.continued ? " continued" : ""}">
<h2>${escapeHtml(day.label)}${day.continued ? " <span>(continued)</span>" : ""}</h2>
${day.items
  .map(
    (item) => `<div class="item"><strong>${escapeHtml(item.time)}</strong><span>${escapeHtml(item.title)}</span></div>`,
  )
  .join("\n")}
</section>`,
        )
        .join("\n")
    : '<p class="empty">No event plans in this range.</p>';
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
@page { margin: 15mm; }
* { box-sizing: border-box; }
body { color: #201631; font: 14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; }
h1 { font-size: 24px; margin: 0 0 8px; }
.meta { color: #594f67; margin: 4px 0; }
.day { break-after: auto; margin-top: 22px; }
.day.continued { break-before: page; }
.day h2 { border-bottom: 2px solid #d9c8ef; font-size: 17px; margin: 0 0 6px; padding-bottom: 5px; }
.day h2 span { color: #675a72; font-size: 13px; font-weight: normal; }
.item { break-inside: avoid; display: grid; gap: 10px; grid-template-columns: minmax(125px, 1fr) 3fr; padding: 7px 0; }
.item strong { font-weight: 600; }
.empty { margin-top: 24px; }
</style></head><body>
<h1>Family calendar</h1>
<p class="meta">${escapeHtml(document.rangeLabel)}</p>
<p class="meta">Time zone: ${escapeHtml(document.timezone)}</p>
<p class="meta">People: ${escapeHtml(people)}</p>
${days}
</body></html>`;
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
}

export function calendarPrintSnapshotKey(input: CalendarPrintInput): string {
  return JSON.stringify({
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
      source_kinds: occurrence.source_kinds,
    })),
    range: input.range,
    timeFormat: input.timeFormat,
    timezone: input.timezone,
  });
}
