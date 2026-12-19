import type {
  CalendarOccurrence,
  CalendarRangeResponse,
} from "@family-manager/family-api/models/calendar";
import { useEffect, useRef, useState } from "react";

import { apiClient } from "../../../api/client";
import {
  homeschoolCalendarGridRange,
  occurrenceIdentity,
  plannedEventsForStudent,
  type HomeschoolPlannedEvent,
} from "../lib/plannedCalendar";

const MAX_CALENDAR_PAGES = 20;

type PlannedState = {
  context: string;
  loading: boolean;
  plans: HomeschoolPlannedEvent[];
};

function verifyPage(
  page: CalendarRangeResponse,
  range: { start: string; end: string },
  timezone: string,
  terminal: boolean,
): void {
  const events = page.source_summaries.filter(
    ({ layer }) => layer === "events",
  );
  if (
    page.coverage.complete !== terminal ||
    page.coverage.start !== range.start ||
    page.coverage.end !== range.end ||
    page.coverage.timezone !== timezone ||
    events.length !== 1 ||
    events[0]?.status !== (terminal ? "complete" : "partial") ||
    events[0]?.count !== page.occurrences.length
  )
    throw new Error("Invalid planned Calendar coverage");
}

export function useHomeschoolPlannedEvents({
  actorKey,
  childId,
  enabled,
  yearMonth,
}: {
  actorKey: string;
  childId: number | null;
  enabled: boolean;
  yearMonth: string;
}) {
  const context =
    enabled && childId !== null ? `${actorKey}:${childId}:${yearMonth}` : "";
  const generation = useRef(0);
  const [state, setState] = useState<PlannedState>({
    context: "",
    loading: false,
    plans: [],
  });

  useEffect(() => {
    const request = ++generation.current;
    if (context === "" || childId === null) return;
    const range = homeschoolCalendarGridRange(yearMonth);
    if (range === null) return;
    const controller = new AbortController();
    const authenticationGeneration = apiClient.authenticationGeneration;
    const current = () =>
      generation.current === request &&
      authenticationGeneration === apiClient.authenticationGeneration &&
      !controller.signal.aborted;
    setState({ context, loading: true, plans: [] });

    void (async () => {
      try {
        const roster = await apiClient.calendarMembers({
          signal: controller.signal,
        });
        if (!current()) return;
        const occurrences: CalendarOccurrence[] = [];
        const occurrenceKeys = new Set<string>();
        const cursors = new Set<string>();
        let cursor: string | undefined;
        let terminal = false;

        for (
          let pageNumber = 0;
          pageNumber < MAX_CALENDAR_PAGES;
          pageNumber += 1
        ) {
          const page = await apiClient.calendarRange(
            {
              ...range,
              timezone: roster.timezone,
              filter: {
                member_ids: [],
                member_match: "any",
                include_visible_to: false,
                layers: ["events"],
                scopes: [],
                tags: [],
                statuses: [],
                busy_modes: [],
                homeschool_only: true,
                show_completed_chores: false,
              },
              limit: 500,
              ...(cursor ? { cursor } : {}),
            },
            { signal: controller.signal },
          );
          if (!current()) return;
          const nextCursor = page.next_cursor;
          if (nextCursor !== null && typeof nextCursor !== "string")
            throw new Error("Missing planned Calendar cursor");
          const isTerminal = nextCursor === null;
          if (
            !isTerminal &&
            (nextCursor.trim() === "" || cursors.has(nextCursor))
          )
            throw new Error("Invalid planned Calendar cursor");
          verifyPage(page, range, roster.timezone, isTerminal);
          for (const occurrence of page.occurrences) {
            const key = occurrenceIdentity(occurrence);
            if (occurrenceKeys.has(key))
              throw new Error("Duplicate planned Calendar occurrence");
            occurrenceKeys.add(key);
            occurrences.push(occurrence);
          }
          if (nextCursor === null) {
            terminal = true;
            break;
          }
          cursors.add(nextCursor);
          cursor = nextCursor;
        }
        if (!terminal) throw new Error("Incomplete planned Calendar range");
        const plans = plannedEventsForStudent({
          childId: childId.toString(),
          occurrences,
          ...range,
        });
        if (current()) setState({ context, loading: false, plans });
      } catch {
        if (current()) setState({ context, loading: false, plans: [] });
      }
    })();

    return () => {
      controller.abort();
      generation.current += 1;
    };
  }, [childId, context, yearMonth]);

  return {
    loading: state.context === context && state.loading,
    plans:
      context !== "" && state.context === context && !state.loading
        ? state.plans
        : [],
  };
}
