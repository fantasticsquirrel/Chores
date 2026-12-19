import type {
  CalendarMember,
  CreateCalendarRequest,
} from "@family-manager/family-api";

import { parseCalendarDate } from "./calendarDate";

export type CalendarEventProposalAudience = "everyone" | "selected";

export type CalendarEventProposalDraft = {
  title: string;
  date: string;
  startTime: string;
  durationMinutes: string;
  startOffsetChoice: "earlier" | "later";
  endOffsetChoice: "earlier" | "later";
  audience: CalendarEventProposalAudience;
  selectedMemberIds: string[];
  needsRide: boolean;
  requesterNote: string;
};

export type CalendarEventProposalErrors = Partial<
  Record<"title" | "date" | "time" | "duration" | "audience" | "roster", string>
>;

export type CalendarEventProposalInput = Omit<
  CreateCalendarRequest,
  "operation_id"
>;

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function proposalRoster(members: CalendarMember[]): CalendarMember[] {
  const found = new Set<string>();
  return members.filter((member) => {
    if (member.active_until !== null || found.has(member.id)) return false;
    found.add(member.id);
    return true;
  });
}

export function initialCalendarEventProposal(
  date: string,
  selfMemberId: string | undefined,
): CalendarEventProposalDraft {
  return {
    title: "",
    date,
    startTime: "16:00",
    durationMinutes: "60",
    startOffsetChoice: "earlier",
    endOffsetChoice: "earlier",
    audience: "everyone",
    selectedMemberIds: selfMemberId ? [selfMemberId] : [],
    needsRide: false,
    requesterNote: "",
  };
}

function validTimezone(timezone: string): boolean {
  if (!timezone.trim() || timezone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
    return true;
  } catch {
    return false;
  }
}

function householdLocalMinute(now: Date, timezone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value;
    const values = [
      value("year"),
      value("month"),
      value("day"),
      value("hour"),
      value("minute"),
    ];
    if (values.some((item) => item === undefined)) return null;
    return `${values[0]}-${values[1]}-${values[2]}T${values[3]}:${values[4]}`;
  } catch {
    return null;
  }
}

function addLocalMinutes(localStart: string, minutes: number): string {
  const [date, time] = localStart.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const end = new Date(Date.UTC(year, month - 1, day, hour, minute + minutes));
  return `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, "0")}-${String(end.getUTCDate()).padStart(2, "0")}T${String(end.getUTCHours()).padStart(2, "0")}:${String(end.getUTCMinutes()).padStart(2, "0")}`;
}

export function buildCalendarEventProposal(
  draft: CalendarEventProposalDraft,
  members: CalendarMember[],
  timezone: string,
  now = new Date(),
):
  | { input: CalendarEventProposalInput; errors: null }
  | { input: null; errors: CalendarEventProposalErrors } {
  const errors: CalendarEventProposalErrors = {};
  const roster = proposalRoster(members);
  const self = roster.filter(({ is_self }) => is_self);
  const title = draft.title.trim();
  if (!title) errors.title = "Enter a title.";
  else if (title.length > 255)
    errors.title = "Keep the title under 256 characters.";

  try {
    parseCalendarDate(draft.date);
  } catch {
    errors.date = "Choose a real calendar day.";
  }
  if (!TIME_PATTERN.test(draft.startTime)) errors.time = "Choose a start time.";
  if (!validTimezone(timezone))
    errors.time = "The household time zone is unavailable.";

  const duration = Number(draft.durationMinutes);
  if (!Number.isInteger(duration) || duration < 5 || duration > 10_080) {
    errors.duration = "Use 5 to 10,080 whole minutes.";
  }
  if (self.length !== 1) {
    errors.roster =
      "Your calendar identity is unavailable. Refresh before proposing.";
  }

  const rosterIds = new Set(roster.map(({ id }) => id));
  const selectedIds = [...new Set(draft.selectedMemberIds)];
  if (selectedIds.some((id) => !rosterIds.has(id))) {
    errors.audience =
      "A selected person is no longer available. Review the people list.";
  }
  if (
    draft.audience === "selected" &&
    self.length === 1 &&
    !selectedIds.some((id) => id !== self[0].id)
  ) {
    errors.audience = "Choose at least one other person.";
  }

  const start = `${draft.date}T${draft.startTime}`;
  const localNow = validTimezone(timezone)
    ? householdLocalMinute(now, timezone)
    : null;
  if (!errors.date && !errors.time && localNow !== null && start <= localNow) {
    errors.date = "Choose a future day and time.";
  }
  if (Object.keys(errors).length > 0) return { input: null, errors };

  const selfId = self[0].id;
  const suggestedMemberIds =
    draft.audience === "everyone"
      ? roster.map(({ id }) => id)
      : [selfId, ...selectedIds.filter((id) => id !== selfId)];
  const note = draft.requesterNote.trim();
  return {
    errors: null,
    input: {
      kind: "new_event",
      proposal: {
        title,
        time: {
          all_day: false,
          start,
          end: addLocalMinutes(start, duration),
          timezone,
          start_offset_choice: draft.startOffsetChoice,
          end_offset_choice: draft.endOffsetChoice,
        },
        requested_scope: draft.audience === "everyone" ? "family" : "selected",
        suggested_member_ids: suggestedMemberIds,
        duration_minutes: duration,
        needs_ride: draft.needsRide,
        recurrence: null,
        private_fields_present: false,
      },
      ...(note ? { requester_note: note } : {}),
    },
  };
}
