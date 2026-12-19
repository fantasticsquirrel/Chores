export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
};

export type CollectedPages<T, TPage> = {
  items: T[];
  pages: TPage[];
  complete: boolean;
  nextCursor: string | null;
  issue: string | null;
};

const DEFAULT_MAX_PAGES = 20;

export async function collectCalendarPages<T, TPage>({
  getItems,
  getNextCursor,
  itemKey,
  load,
  maxPages = DEFAULT_MAX_PAGES,
}: {
  getItems: (page: TPage) => T[];
  getNextCursor: (page: TPage) => string | null;
  itemKey: (item: T) => string;
  load: (cursor?: string) => Promise<TPage>;
  maxPages?: number;
}): Promise<CollectedPages<T, TPage>> {
  if (!Number.isInteger(maxPages) || maxPages < 1)
    throw new Error("Calendar page limit must be a positive integer.");

  const pages: TPage[] = [];
  const items = new Map<string, T>();
  const cursors = new Set<string>();
  let cursor: string | undefined;

  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    let page: TPage;
    try {
      page = await load(cursor);
    } catch (error) {
      const failure = error as { name?: string; status?: number };
      if (
        failure.name === "AbortError" ||
        failure.status === 401 ||
        failure.status === 403
      ) {
        throw error;
      }
      if (pages.length === 0) throw error;
      return {
        items: [...items.values()],
        pages,
        complete: false,
        nextCursor: cursor ?? null,
        issue: "More calendar results could not be loaded. Retry, or narrow the date range or filters.",
      };
    }
    pages.push(page);
    for (const item of getItems(page)) items.set(itemKey(item), item);

    const nextCursor = getNextCursor(page);
    if (nextCursor === null) {
      return {
        items: [...items.values()],
        pages,
        complete: true,
        nextCursor: null,
        issue: null,
      };
    }
    if (cursors.has(nextCursor) || nextCursor === cursor) {
      return {
        items: [...items.values()],
        pages,
        complete: false,
        nextCursor,
        issue: "Calendar paging repeated a cursor. Retry, or narrow the date range or filters.",
      };
    }
    cursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    items: [...items.values()],
    pages,
    complete: false,
    nextCursor: cursor ?? null,
    issue: `Calendar coverage reached the ${maxPages}-page safety limit. Narrow the date range or filters.`,
  };
}
