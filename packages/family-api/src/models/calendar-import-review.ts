import type {
  CalendarIcsImportPreview,
  CalendarImportCommitRequest,
} from "./calendar-coordination";

export type CalendarImportAction =
  CalendarImportCommitRequest["selections"][number]["action"];
export type CalendarImportReviewItem = {
  action: CalendarImportAction;
  publish: boolean;
};
export type CalendarImportReview = Record<string, CalendarImportReviewItem>;
export type CalendarImportTimezoneChoices = Record<string, string>;

export const CALENDAR_ICS_MAX_BYTES = 2 * 1024 * 1024;
export const CALENDAR_IMPORT_PAGE_SIZE = 10;

export function calendarImportAllowedActions(
  item: CalendarIcsImportPreview["items"][number],
): CalendarImportAction[] {
  if (!item.duplicate) return ["create", "skip"];
  return item.action === "review_update" ? ["skip", "review_update"] : ["skip"];
}

export function initialCalendarImportReview(
  preview: CalendarIcsImportPreview,
): CalendarImportReview {
  return Object.fromEntries(
    preview.items.map((item) => [
      item.id,
      { action: item.duplicate ? "skip" : "create", publish: false },
    ]),
  );
}

export function changeCalendarImportReview(
  preview: CalendarIcsImportPreview,
  review: CalendarImportReview,
  itemId: string,
  change: Partial<CalendarImportReviewItem>,
): CalendarImportReview {
  const item = preview.items.find(({ id }) => id === itemId);
  if (!item) return review;
  const current = review[itemId] ?? {
    action: item.duplicate ? "skip" : "create",
    publish: false,
  };
  const requestedAction = change.action ?? current.action;
  const action = calendarImportAllowedActions(item).includes(requestedAction)
    ? requestedAction
    : "skip";
  return {
    ...review,
    [itemId]: {
      action,
      publish:
        action === "create" && (change.publish ?? current.publish) === true,
    },
  };
}

export type CalendarImportSelectionResult =
  | { ok: true; selections: CalendarImportCommitRequest["selections"] }
  | { ok: false; message: string; item_id?: string };

export function calendarImportSelections(
  preview: CalendarIcsImportPreview,
  review: CalendarImportReview,
  timezoneChoices: CalendarImportTimezoneChoices,
): CalendarImportSelectionResult {
  const selections: CalendarImportCommitRequest["selections"] = [];
  for (const item of preview.items) {
    const selected = review[item.id];
    if (
      !selected ||
      !calendarImportAllowedActions(item).includes(selected.action)
    ) {
      return {
        ok: false,
        item_id: item.id,
        message: `Choose what to do with “${item.title}”.`,
      };
    }
    let timezone: string | undefined;
    if (item.source_tzid) {
      const requirement = preview.timezone_choices_required.find(
        ({ source_tzid }) => source_tzid === item.source_tzid,
      );
      if (!requirement || requirement.candidates.length === 0) {
        if (selected.action !== "skip") {
          return {
            ok: false,
            item_id: item.id,
            message: `No time-zone choices are available for ${item.source_tzid}. Skip this item or request a new preview.`,
          };
        }
      } else if (selected.action !== "skip") {
        const choice = timezoneChoices[item.source_tzid];
        if (!choice || !requirement.candidates.includes(choice)) {
          return {
            ok: false,
            item_id: item.id,
            message: `Choose a time zone for ${item.source_tzid}.`,
          };
        }
        timezone = choice;
      }
    }
    selections.push({
      item_id: item.id,
      action: selected.action,
      publish: selected.action === "create" && selected.publish,
      ...(timezone ? { timezone } : {}),
    });
  }
  return { ok: true, selections };
}

export function calendarImportSelectionFingerprint(
  previewId: string,
  selections: CalendarImportCommitRequest["selections"],
): string {
  return JSON.stringify([previewId, selections]);
}

export function calendarImportTimeLabel(
  item: CalendarIcsImportPreview["items"][number],
): string {
  const time = item.time;
  if (time.all_day) {
    return `${time.start} to ${time.end} (end exclusive) · ${time.timezone}`;
  }
  return `${time.start.replace("T", " ")} to ${time.end.replace("T", " ")} · ${time.timezone}`;
}

export function calendarImportSummary(preview: CalendarIcsImportPreview) {
  return {
    importable: preview.items.length,
    duplicates: preview.items.filter(({ duplicate }) => duplicate).length,
    conflicts: preview.items.reduce(
      (total, { conflict_count }) => total + conflict_count,
      0,
    ),
    skipped: preview.skipped.length,
  };
}
