import type {
  CalendarLayerItem,
  CalendarLayersResponse,
  CalendarOccurrence,
  CalendarRangeResponse,
  CalendarRequest,
  CalendarSourceSummary,
} from "@family-manager/family-api";

export const CALENDAR_PAGE_LIMIT = 500;
export const CALENDAR_MAX_AUTO_PAGES = 20;

type CursorPage<T> = {
  items: T[];
  next_cursor: string | null;
};

export type CollectedCalendarPages<TPage, TItem> = {
  pages: TPage[];
  items: TItem[];
  complete: boolean;
  warning: string | null;
};

export class CalendarPagingError<TItem> extends Error {
  readonly partialItems: TItem[];

  constructor(message: string, partialItems: TItem[]) {
    super(message);
    this.name = "CalendarPagingError";
    this.partialItems = partialItems;
  }
}

export async function collectCalendarPages<TPage, TItem>({
  load,
  pageItems,
  itemKey,
  maxPages = CALENDAR_MAX_AUTO_PAGES,
}: {
  load: (cursor: string | undefined) => Promise<TPage>;
  pageItems: (page: TPage) => CursorPage<TItem>;
  itemKey: (item: TItem) => string;
  maxPages?: number;
}): Promise<CollectedCalendarPages<TPage, TItem>> {
  const pages: TPage[] = [];
  const uniqueItems = new Map<string, TItem>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    let page: TPage;
    try {
      page = await load(cursor);
    } catch (error: unknown) {
      const failure = error as { name?: string; status?: number };
      if (
        failure.name === "AbortError" ||
        failure.status === 401 ||
        failure.status === 403
      ) {
        throw error;
      }
      throw new CalendarPagingError(
        "A later calendar page could not be loaded. Retry to verify the complete result.",
        [...uniqueItems.values()],
      );
    }
    pages.push(page);
    const normalized = pageItems(page);
    normalized.items.forEach((item) => uniqueItems.set(itemKey(item), item));
    const nextCursor = normalized.next_cursor;
    if (nextCursor === null) {
      return {
        pages,
        items: [...uniqueItems.values()],
        complete: true,
        warning: null,
      };
    }
    if (seenCursors.has(nextCursor)) {
      return {
        pages,
        items: [...uniqueItems.values()],
        complete: false,
        warning:
          "Calendar paging stopped because the server repeated a page. Retry or narrow the dates and filters.",
      };
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    pages,
    items: [...uniqueItems.values()],
    complete: false,
    warning:
      "This result reached the safe paging limit. Narrow the dates or filters, then retry for complete coverage.",
  };
}

export function occurrenceKey(item: CalendarOccurrence): string {
  return `${item.event_id}:${item.original_occurrence_key}`;
}

export function layerItemKey(item: CalendarLayerItem): string {
  return `${item.layer}:${item.id}:${item.date}`;
}

export function mergeSourceSummaries(
  pages: Array<{ source_summaries: CalendarSourceSummary[] }>,
): CalendarSourceSummary[] {
  const summaries = new Map<string, CalendarSourceSummary>();
  pages.forEach((page) =>
    page.source_summaries.forEach((summary) =>
      summaries.set(summary.layer, summary),
    ),
  );
  return [...summaries.values()];
}

export async function collectRangePages(
  load: (cursor: string | undefined) => Promise<CalendarRangeResponse>,
) {
  return collectCalendarPages({
    load,
    pageItems: (page) => ({
      items: page.occurrences,
      next_cursor: page.next_cursor,
    }),
    itemKey: occurrenceKey,
  });
}

export function hasCompleteTerminalCoverage(
  result: {
    complete: boolean;
    pages: Array<{ coverage: { complete: boolean } }>;
  },
): boolean {
  return (
    result.complete &&
    result.pages.length > 0 &&
    result.pages.at(-1)?.coverage.complete === true
  );
}

export async function collectLayerPages(
  load: (cursor: string | undefined) => Promise<CalendarLayersResponse>,
) {
  return collectCalendarPages({
    load,
    pageItems: (page) => page,
    itemKey: layerItemKey,
  });
}

export async function collectRequestPages(
  load: (
    cursor: string | undefined,
  ) => Promise<{ items: CalendarRequest[]; next_cursor: string | null }>,
) {
  return collectCalendarPages({
    load,
    pageItems: (page) => page,
    itemKey: (request: CalendarRequest) => request.id,
  });
}
