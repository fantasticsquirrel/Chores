import type {
  CalendarMember,
  CalendarRequest,
  EventTime,
} from "@family-manager/family-api/models/calendar";

export type RequestDraft = {
  title: string;
  date: string;
  start: string;
  end: string;
  audience: "family" | "selected";
  suggested: string[];
  needsRide: boolean;
  note: string;
};

export const emptyRequestDraft = (): RequestDraft => ({
  title: "",
  date: "",
  start: "15:00",
  end: "16:00",
  audience: "family",
  suggested: [],
  needsRide: false,
  note: "",
});

export function draftFromCalendarRequest(
  request: CalendarRequest,
): RequestDraft {
  const { time } = request.proposal;
  return {
    title: request.proposal.title,
    date: time.start.slice(0, 10),
    start: time.all_day ? "00:00" : time.start.slice(11, 16),
    end: time.all_day ? "23:59" : time.end.slice(11, 16),
    audience:
      request.proposal.requested_scope === "family" ? "family" : "selected",
    suggested: [...request.proposal.suggested_member_ids],
    needsRide: request.proposal.needs_ride,
    note: request.requester_note ?? "",
  };
}

export function validRequestDraft(draft: RequestDraft): boolean {
  return Boolean(
    draft.title.trim() &&
    /^\d{4}-\d{2}-\d{2}$/.test(draft.date) &&
    /^\d{2}:\d{2}$/.test(draft.start) &&
    /^\d{2}:\d{2}$/.test(draft.end) &&
    draft.end > draft.start,
  );
}

export function requestDraftTime(
  draft: RequestDraft,
  timezone: string,
): EventTime {
  return {
    all_day: false,
    start: `${draft.date}T${draft.start}`,
    end: `${draft.date}T${draft.end}`,
    timezone,
  };
}

export function requestTimeLabel(request: CalendarRequest): string {
  const time = request.proposal.time;
  return time.all_day
    ? `${time.start} · all day`
    : `${time.start.replace("T", " ")}–${time.end.slice(11, 16)}`;
}

export function requestAudienceLabel(
  request: CalendarRequest,
  members: CalendarMember[],
): string {
  if (request.proposal.requested_scope === "family") return "Everyone";
  return [
    ...new Set([
      request.requester_member.id,
      ...request.proposal.suggested_member_ids,
    ]),
  ]
    .map((id) =>
      id === request.requester_member.id
        ? request.requester_member.display_name
        : (members.find((member) => member.id === id)?.display_name ??
          "Unavailable person"),
    )
    .join(", ");
}

export function recurrenceApprovalLabel(
  request: CalendarRequest,
): string | null {
  if (request.recurrence_scope === "occurrence") return "This date only";
  if (request.recurrence_scope === "following")
    return "This and following dates";
  if (request.recurrence_scope === "series") return "Entire series";
  return null;
}
