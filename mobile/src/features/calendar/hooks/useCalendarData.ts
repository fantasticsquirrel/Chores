import type {
  CalendarFilter,
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
  CalendarRequest,
  CalendarSourceSummary,
  CalendarViewMode,
  SavedCalendarView,
} from "@family-manager/family-api/models/calendar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { apiClient } from "../../../api/client";
import type { AuthSessionResponse, FamilyModule } from "../../../api/models";
import { formatError, isParentRole } from "../../../utils/format";
import {
  calendarRangeForView,
  type CalendarWeekStart,
} from "../lib/calendarPresentation";
import { reconcileCalendarFilterMembers } from "../lib/calendarFilter";
import { collectCalendarPages } from "../lib/calendarPaging";
import {
  isCalendarAccessLoss,
  isTransientCalendarFailure,
  loadCalendarRangePages,
  mergedCalendarSummaries,
} from "../lib/calendarDataLoading";

export const defaultCalendarFilter = (): CalendarFilter => ({
  member_ids: [],
  member_match: "any",
  include_visible_to: false,
  layers: ["events"],
  scopes: [],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
});

type CalendarData = {
  members: CalendarMember[];
  timezone: string;
  defaultMemberId: string | null;
  occurrences: CalendarOccurrence[];
  layerItems: CalendarLayerItem[];
  sourceSummaries: CalendarSourceSummary[];
  views: SavedCalendarView[];
  requests: CalendarRequest[];
};

const emptyData: CalendarData = {
  members: [],
  timezone: "UTC",
  defaultMemberId: null,
  occurrences: [],
  layerItems: [],
  sourceSummaries: [],
  views: [],
  requests: [],
};

export function useCalendarData({
  anchor,
  filter,
  mode,
  onTimezoneVerified,
  refreshAccess,
  search,
  session,
  weekStart,
}: {
  anchor: string;
  filter: CalendarFilter;
  mode: CalendarViewMode;
  onTimezoneVerified?: (timezone: string | null) => void;
  refreshAccess: () => Promise<FamilyModule[]>;
  search: string;
  session: AuthSessionResponse;
  weekStart: CalendarWeekStart;
}) {
  const actorKey = `${session.user.household_id}:${session.user.id}:${session.user.role}`;
  const timezoneVerifiedRef = useRef(onTimezoneVerified);
  timezoneVerifiedRef.current = onTimezoneVerified;
  const [data, setData] = useState<CalendarData>(emptyData);
  const [shellLoading, setShellLoading] = useState(true);
  const [rangeLoading, setRangeLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [layerError, setLayerError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [accessRevoked, setAccessRevoked] = useState(false);
  const [shellVerified, setShellVerified] = useState(false);
  const [rangeVerified, setRangeVerified] = useState(false);
  const filterBlocked = useMemo(
    () => reconcileCalendarFilterMembers(filter, data.members).blocked,
    [data.members, filter],
  );
  const shellGeneration = useRef(0);
  const rangeGeneration = useRef(0);
  const requestGeneration = useRef(0);
  const viewGeneration = useRef(0);
  const rangeAbort = useRef<AbortController | null>(null);
  const approvedRange = useRef(false);
  const actorActive = useRef(false);
  const range = useMemo(
    () => calendarRangeForView(mode, anchor, weekStart),
    [anchor, mode, weekStart],
  );

  const revokeAccess = useCallback(
    (
      message = "Calendar access changed. Reload your account access to continue.",
    ) => {
      shellGeneration.current += 1;
      rangeGeneration.current += 1;
      requestGeneration.current += 1;
      viewGeneration.current += 1;
      rangeAbort.current?.abort();
      approvedRange.current = false;
      setShellVerified(false);
      setRangeVerified(false);
      setAccessRevoked(true);
      setStale(false);
      setData(emptyData);
      setError(message);
      timezoneVerifiedRef.current?.(null);
    },
    [],
  );

  const loadShell = useCallback(async () => {
    if (!actorActive.current) return false;
    const request = ++shellGeneration.current;
    const auth = apiClient.authenticationGeneration;
    const current = () =>
      request === shellGeneration.current &&
      auth === apiClient.authenticationGeneration;
    setShellLoading(true);
    setShellVerified(false);
    setStale(approvedRange.current);
    setError(null);
    setRequestError(null);
    try {
      const requestPages = collectCalendarPages({
        getItems: (
          page: Awaited<ReturnType<typeof apiClient.calendarRequests>>,
        ) => page.items,
        getNextCursor: (page) => page.next_cursor,
        itemKey: (item) => item.id,
        load: (cursor) =>
          apiClient.calendarRequests({
            limit: 500,
            ...(cursor ? { cursor } : {}),
          }),
      });
      const [membersResult, viewsResult, requestsResult] =
        await Promise.allSettled([
          apiClient.calendarMembers(),
          apiClient.calendarViews(),
          requestPages,
        ]);
      if (!current()) return;
      const denied = [membersResult, viewsResult, requestsResult].find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected" && isCalendarAccessLoss(result.reason),
      );
      if (denied) throw denied.reason;
      if (membersResult.status === "rejected") throw membersResult.reason;
      timezoneVerifiedRef.current?.(membersResult.value.timezone);
      setAccessRevoked(false);
      setData((old) => ({
        ...old,
        members: membersResult.value.members,
        timezone: membersResult.value.timezone,
        defaultMemberId: membersResult.value.default_member_id,
        views:
          viewsResult.status === "fulfilled"
            ? viewsResult.value.items
            : old.views,
        requests:
          requestsResult.status === "fulfilled"
            ? requestsResult.value.items
            : old.requests,
      }));
      if (viewsResult.status === "rejected")
        setError(`Saved views unavailable: ${formatError(viewsResult.reason)}`);
      if (requestsResult.status === "rejected")
        setRequestError(formatError(requestsResult.reason));
      else if (requestsResult.value.issue)
        setRequestError(requestsResult.value.issue);
      const verifiedRequests =
        requestsResult.status === "fulfilled" &&
        requestsResult.value.issue === null;
      setShellVerified(verifiedRequests);
      if (!verifiedRequests) setStale(approvedRange.current);
    } catch (caught) {
      if (!current()) return;
      if (isCalendarAccessLoss(caught)) revokeAccess();
      else if (isTransientCalendarFailure(caught)) {
        if (approvedRange.current) setStale(true);
        setError(
          approvedRange.current
            ? `Offline: showing the last complete calendar range. ${formatError(caught)}`
            : formatError(caught),
        );
      } else {
        approvedRange.current = false;
        setData(emptyData);
        setStale(false);
        setError(formatError(caught));
      }
    } finally {
      if (current()) setShellLoading(false);
    }
  }, [revokeAccess]);

  const loadRange = useCallback(async () => {
    if (
      !actorActive.current ||
      !data.defaultMemberId ||
      accessRevoked ||
      !shellVerified
    )
      return;
    if (filterBlocked) {
      rangeGeneration.current += 1;
      rangeAbort.current?.abort();
      approvedRange.current = false;
      setRangeVerified(false);
      setStale(false);
      setData((old) => ({
        ...old,
        occurrences: [],
        layerItems: [],
        sourceSummaries: [],
      }));
      setError(
        "A selected person is no longer available. Choose people again before loading plans.",
      );
      return;
    }
    const request = ++rangeGeneration.current;
    const auth = apiClient.authenticationGeneration;
    rangeAbort.current?.abort();
    const controller = new AbortController();
    rangeAbort.current = controller;
    const current = () =>
      request === rangeGeneration.current &&
      auth === apiClient.authenticationGeneration &&
      !controller.signal.aborted;
    setRangeLoading(true);
    setRangeVerified(false);
    setStale(approvedRange.current);
    setError(null);
    setLayerError(null);
    const effectiveFilter: CalendarFilter =
      !isParentRole(session.user.role) && filter.member_ids.length === 0
        ? { ...filter, member_ids: [data.defaultMemberId] }
        : filter;
    try {
      const [eventResult, layerResult] = await loadCalendarRangePages({
        filter: effectiveFilter,
        range,
        search,
        signal: controller.signal,
        timezone: data.timezone,
      });
      if (!current()) return;
      if (eventResult.status === "rejected") throw eventResult.reason;
      const lastEventPage = eventResult.value.pages.at(-1);
      if (
        !eventResult.value.complete ||
        lastEventPage?.coverage.complete === false
      ) {
        setStale(approvedRange.current);
        setRangeVerified(false);
        setError(
          eventResult.value.issue ??
            "Calendar coverage is incomplete. Retry, or narrow the date range or filters.",
        );
        return;
      }
      if (layerResult.status === "rejected") {
        if (
          isCalendarAccessLoss(layerResult.reason) &&
          layerResult.reason.status === 401
        )
          throw layerResult.reason;
        if (
          isCalendarAccessLoss(layerResult.reason) &&
          layerResult.reason.status === 403
        ) {
          setData((old) => ({
            ...old,
            occurrences: eventResult.value.items,
            layerItems: [],
            sourceSummaries: mergedCalendarSummaries(eventResult.value.pages),
          }));
          setLayerError(formatError(layerResult.reason));
          setRangeVerified(false);
          setStale(true);
          return;
        }
        setLayerError(formatError(layerResult.reason));
        setRangeVerified(false);
        setStale(approvedRange.current);
        return;
      }
      if (!layerResult.value.complete) {
        setLayerError(layerResult.value.issue);
        setRangeVerified(false);
        setStale(approvedRange.current);
        return;
      }
      const layerValue = layerResult.value;
      setData((old) => ({
        ...old,
        occurrences: eventResult.value.items,
        layerItems: layerValue?.items ?? [],
        sourceSummaries: [
          ...mergedCalendarSummaries(eventResult.value.pages),
          ...(layerValue ? mergedCalendarSummaries(layerValue.pages) : []),
        ],
      }));
      approvedRange.current = true;
      setRangeVerified(true);
      setStale(false);
    } catch (caught) {
      if (!current()) return;
      if (isCalendarAccessLoss(caught)) revokeAccess();
      else if (isTransientCalendarFailure(caught)) {
        setRangeVerified(false);
        setStale(approvedRange.current);
        setError(
          approvedRange.current
            ? `Offline: showing the last complete calendar range. ${formatError(caught)}`
            : formatError(caught),
        );
      } else {
        approvedRange.current = false;
        setRangeVerified(false);
        setData((old) => ({
          ...old,
          occurrences: [],
          layerItems: [],
          sourceSummaries: [],
        }));
        setStale(false);
        setError(formatError(caught));
      }
    } finally {
      if (current()) setRangeLoading(false);
    }
  }, [
    accessRevoked,
    data.defaultMemberId,
    data.timezone,
    filter,
    filterBlocked,
    range,
    revokeAccess,
    search,
    session.user.role,
    shellVerified,
  ]);

  const reloadRequests = useCallback(async () => {
    const request = ++requestGeneration.current;
    const auth = apiClient.authenticationGeneration;
    setRequestError(null);
    try {
      const result = await collectCalendarPages({
        getItems: (
          page: Awaited<ReturnType<typeof apiClient.calendarRequests>>,
        ) => page.items,
        getNextCursor: (page) => page.next_cursor,
        itemKey: (item) => item.id,
        load: (cursor) =>
          apiClient.calendarRequests({
            limit: 500,
            ...(cursor ? { cursor } : {}),
          }),
      });
      if (
        request !== requestGeneration.current ||
        auth !== apiClient.authenticationGeneration
      )
        return;
      setData((old) => ({ ...old, requests: result.items }));
      if (result.issue) setRequestError(result.issue);
    } catch (caught) {
      if (
        request !== requestGeneration.current ||
        auth !== apiClient.authenticationGeneration
      )
        return;
      if (isCalendarAccessLoss(caught)) revokeAccess();
      else setRequestError(formatError(caught));
    }
  }, [revokeAccess]);

  const reloadViews = useCallback(async () => {
    const request = ++viewGeneration.current;
    const auth = apiClient.authenticationGeneration;
    try {
      const response = await apiClient.calendarViews();
      if (
        request === viewGeneration.current &&
        auth === apiClient.authenticationGeneration
      )
        setData((old) => ({ ...old, views: response.items }));
    } catch (caught) {
      if (
        request !== viewGeneration.current ||
        auth !== apiClient.authenticationGeneration
      )
        return;
      if (isCalendarAccessLoss(caught)) revokeAccess();
      else setError(`Saved views unavailable: ${formatError(caught)}`);
    }
  }, [revokeAccess]);

  useEffect(() => {
    actorActive.current = true;
    approvedRange.current = false;
    rangeAbort.current?.abort();
    setData(emptyData);
    setStale(false);
    setAccessRevoked(false);
    setShellVerified(false);
    setRangeVerified(false);
    setError(null);
    void loadShell();
    return () => {
      actorActive.current = false;
      shellGeneration.current += 1;
      rangeGeneration.current += 1;
      requestGeneration.current += 1;
      viewGeneration.current += 1;
      rangeAbort.current?.abort();
    };
  }, [actorKey, loadShell]);
  useEffect(() => {
    void loadRange();
  }, [loadRange]);

  const reloadAll = useCallback(async () => {
    if (!actorActive.current) return;
    setShellVerified(false);
    setRangeVerified(false);
    setStale(approvedRange.current);
    try {
      const modules = await refreshAccess();
      if (!actorActive.current) return;
      if (!modules.some(({ key }) => key === "calendar")) {
        revokeAccess();
        return;
      }
      await loadShell();
    } catch (caught) {
      if (isCalendarAccessLoss(caught)) revokeAccess();
      else
        setError(`Could not refresh calendar access: ${formatError(caught)}`);
    }
  }, [loadShell, refreshAccess, revokeAccess]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && stale && !accessRevoked) void reloadAll();
    });
    return () => subscription.remove();
  }, [accessRevoked, reloadAll, stale]);

  return {
    accessRevoked,
    data,
    error,
    layerError,
    loading: shellLoading || rangeLoading,
    range,
    requestError,
    revokeAccess,
    stale,
    filterBlocked,
    writeReady:
      shellVerified && rangeVerified && !filterBlocked && !accessRevoked,
    reloadAll,
    reloadRange: loadRange,
    reloadRequests,
    reloadViews,
  };
}
