import type { CalendarFilter } from "@family-manager/family-api";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { buildRangeQuery } from "../lib/calendarFilter";
import {
  CALENDAR_PAGE_LIMIT,
  collectLayerPages,
  collectRangePages,
  hasCompleteTerminalCoverage,
  mergeSourceSummaries,
} from "../lib/calendarPaging";

type Context = {
  membersLoaded: boolean;
  range: { start: string; end: string };
  timezone: string;
  filter: CalendarFilter;
  filterBlocked: boolean;
  setActionMessage: (message: string | null) => void;
  onAccessLoss: () => void;
};

export function useCalendarPagedRange(c: Context) {
  const {
    filter,
    filterBlocked,
    membersLoaded,
    range,
    setActionMessage,
    onAccessLoss,
    timezone,
  } = c;
  const [occurrences, setOccurrences] = useState<
    Awaited<ReturnType<typeof collectRangePages>>["items"]
  >([]);
  const [layerItems, setLayerItems] = useState<
    Awaited<ReturnType<typeof collectLayerPages>>["items"]
  >([]);
  const [sources, setSources] = useState<
    ReturnType<typeof mergeSourceSummaries>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dataStale, setDataStale] = useState(true);
  const generation = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);

  const clearRange = useCallback(() => {
    generation.current += 1;
    activeRequest.current?.abort();
    setOccurrences([]);
    setLayerItems([]);
    setSources([]);
    setError(null);
    setDataStale(true);
    setLoading(true);
  }, []);

  const loadRange = useCallback(async () => {
    if (!membersLoaded) return;
    if (filterBlocked) {
      activeRequest.current?.abort();
      setOccurrences([]);
      setLayerItems([]);
      setSources([]);
      setError(null);
      setDataStale(true);
      setLoading(false);
      return;
    }
    const requestGeneration = ++generation.current;
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    setDataStale(true);
    setError(null);
    try {
      const request = buildRangeQuery(range.start, range.end, timezone, filter);
      const optionalLayers = filter.layers.filter(
        (layer) => layer !== "events",
      ) as Array<"chores" | "attendance" | "birthdays">;
      const [calendarResult, layersResult] = await Promise.allSettled([
        collectRangePages((cursor) =>
          apiClient.calendarRange(
            { ...request, cursor, limit: CALENDAR_PAGE_LIMIT },
            { signal: controller.signal },
          ),
        ),
        optionalLayers.length
          ? collectLayerPages((cursor) =>
              apiClient.calendarLayers(
                {
                  start: range.start,
                  end: range.end,
                  timezone,
                  layers: optionalLayers,
                  member_ids: filter.member_ids,
                  member_match: filter.member_match,
                  include_completed_chores: filter.show_completed_chores,
                  cursor,
                  limit: CALENDAR_PAGE_LIMIT,
                },
                { signal: controller.signal },
              ),
            )
          : Promise.resolve({
              items: [],
              pages: [],
              complete: true,
              warning: null,
            }),
      ]);
      if (requestGeneration !== generation.current) return;
      if (calendarResult.status === "rejected") throw calendarResult.reason;
      const calendar = calendarResult.value;
      const eventSources = mergeSourceSummaries(calendar.pages);
      if (layersResult.status === "rejected") {
        if (
          layersResult.reason instanceof ApiClientError &&
          layersResult.reason.status === 401
        ) {
          throw layersResult.reason;
        }
        if (
          layersResult.reason instanceof ApiClientError &&
          layersResult.reason.status === 403
        ) {
          setOccurrences(calendar.items);
          setLayerItems([]);
          setSources(eventSources);
          setDataStale(true);
          setError(
            `Some calendar layers are no longer available: ${formatApiError(layersResult.reason)}`,
          );
          return;
        }
        throw layersResult.reason;
      }
      const layers = layersResult.value;
      const layerSources = mergeSourceSummaries(layers.pages);
      setOccurrences(calendar.items);
      setLayerItems(layers.items);
      setSources([
        ...eventSources.filter(
          (summary) =>
            !layerSources.some(({ layer }) => layer === summary.layer),
        ),
        ...layerSources,
      ]);
      const complete =
        hasCompleteTerminalCoverage(calendar) && layers.complete;
      setDataStale(!complete);
      if (!complete) {
        setActionMessage(
          calendar.warning ??
            layers.warning ??
            "This range is incomplete. Refine the dates or filters, then retry before making changes.",
        );
      }
    } catch (loadError: unknown) {
      if (
        requestGeneration === generation.current &&
        (loadError as { name?: string }).name !== "AbortError"
      ) {
        if (
          loadError instanceof ApiClientError &&
          [401, 403].includes(loadError.status)
        ) {
          setOccurrences([]);
          setLayerItems([]);
          setSources([]);
          onAccessLoss();
        }
        setDataStale(true);
        setError(
          `Could not load this calendar range: ${formatApiError(loadError)}`,
        );
      }
    } finally {
      if (requestGeneration === generation.current) setLoading(false);
    }
  }, [
    filter,
    filterBlocked,
    membersLoaded,
    onAccessLoss,
    range.end,
    range.start,
    setActionMessage,
    timezone,
  ]);

  useEffect(() => {
    void loadRange();
    return () => {
      generation.current += 1;
      activeRequest.current?.abort();
    };
  }, [loadRange]);

  return {
    clearRange,
    dataStale,
    error,
    layerItems,
    loading,
    loadRange,
    occurrences,
    sources,
  };
}
