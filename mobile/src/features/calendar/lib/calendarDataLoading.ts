import type {
  CalendarFilter,
  CalendarOccurrence,
  CalendarSourceSummary,
} from "@family-manager/family-api/models/calendar";

import { ApiClientError, apiClient } from "../../../api/client";
import { collectCalendarPages } from "./calendarPaging";

type CalendarRange = { start: string; end: string };

type EventPage = {
  occurrences: CalendarOccurrence[];
  source_summaries: CalendarSourceSummary[];
  next_cursor: string | null;
  coverage: { complete: boolean };
};

function occurrenceKey(item: CalendarOccurrence): string {
  return `${item.event_id}:${item.original_occurrence_key}`;
}

export function isCalendarAccessLoss(error: unknown): error is ApiClientError {
  return (
    error instanceof ApiClientError &&
    (error.status === 401 || error.status === 403)
  );
}

export function isTransientCalendarFailure(error: unknown): boolean {
  return (
    !(error instanceof ApiClientError) ||
    error.status === 429 ||
    error.status >= 500
  );
}

export function mergedCalendarSummaries(
  pages: Array<{ source_summaries: CalendarSourceSummary[] }>,
): CalendarSourceSummary[] {
  const summaries = new Map<string, CalendarSourceSummary>();
  for (const page of pages)
    for (const summary of page.source_summaries)
      summaries.set(summary.layer, summary);
  return [...summaries.values()];
}

export async function loadCalendarRangePages({
  filter,
  range,
  search,
  signal,
  timezone,
}: {
  filter: CalendarFilter;
  range: CalendarRange;
  search: string;
  signal: AbortSignal;
  timezone: string;
}) {
  const eventPages = collectCalendarPages<CalendarOccurrence, EventPage>({
    getItems: (page) => page.occurrences,
    getNextCursor: (page) => page.next_cursor,
    itemKey: occurrenceKey,
    load: async (cursor) =>
      search.trim()
        ? apiClient
            .calendarSearch(
              {
                q: search.trim(),
                ...range,
                timezone,
                filter,
                limit: 500,
                ...(cursor ? { cursor } : {}),
              },
              { signal },
            )
            .then((page) => ({
              occurrences: page.items,
              source_summaries: [] as CalendarSourceSummary[],
              next_cursor: page.next_cursor,
              coverage: { complete: page.next_cursor === null },
            }))
        : apiClient.calendarRange(
            {
              ...range,
              timezone,
              filter,
              limit: 500,
              ...(cursor ? { cursor } : {}),
            },
            { signal },
          ),
  });
  const layerKinds = filter.layers.filter((layer) => layer !== "events");
  const layerPages = layerKinds.length
    ? collectCalendarPages({
        getItems: (
          page: Awaited<ReturnType<typeof apiClient.calendarLayers>>,
        ) => page.items,
        getNextCursor: (page) => page.next_cursor,
        itemKey: (item) => `${item.layer}:${item.id}`,
        load: (cursor) =>
          apiClient.calendarLayers(
            {
              ...range,
              timezone,
              layers: layerKinds,
              member_ids: filter.member_ids,
              member_match: filter.member_match,
              include_completed_chores: filter.show_completed_chores,
              limit: 500,
              ...(cursor ? { cursor } : {}),
            },
            { signal },
          ),
      })
    : Promise.resolve({
        items: [],
        pages: [],
        complete: true,
        nextCursor: null,
        issue: null,
      });
  return Promise.allSettled([eventPages, layerPages]);
}
