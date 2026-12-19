import type {
  CalendarDisplay,
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
  CalendarReminderPreferences,
  CalendarRequest,
  SavedCalendarView,
} from "@family-manager/family-api";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { reconcileCalendarFilterMembers } from "../lib/calendarFilter";
import {
  CALENDAR_PAGE_LIMIT,
  collectRequestPages,
} from "../lib/calendarPaging";
import type { CalendarConflictReview } from "../lib/calendarRequestApproval";

type Context = {
  filter: CalendarFilter;
  expectManageGrant: boolean;
  hasParentGrant: boolean;
  sessionKey: string;
  handleAccessLoss: () => void;
  loadRange: () => Promise<unknown>;
  setActionError: Dispatch<SetStateAction<string | null>>;
  setActionMessage: Dispatch<SetStateAction<string | null>>;
  setDisplayOpen: Dispatch<SetStateAction<boolean>>;
  setDisplays: Dispatch<SetStateAction<CalendarDisplay[]>>;
  setFilterBlocked: Dispatch<SetStateAction<boolean>>;
  setFilterState: Dispatch<SetStateAction<CalendarFilter>>;
  setMemberError: Dispatch<SetStateAction<string | null>>;
  setMembers: Dispatch<SetStateAction<CalendarMember[]>>;
  setPreferences: Dispatch<SetStateAction<CalendarReminderPreferences | null>>;
  setRequestConflict: Dispatch<SetStateAction<CalendarConflictReview | null>>;
  setRequests: Dispatch<SetStateAction<CalendarRequest[]>>;
  setSearchResults: Dispatch<SetStateAction<CalendarOccurrence[] | null>>;
  setSelectedRequest: Dispatch<SetStateAction<CalendarRequest | null>>;
  setTimezone: Dispatch<SetStateAction<string>>;
  setViews: Dispatch<SetStateAction<SavedCalendarView[]>>;
};

export function useCalendarShell(c: Context) {
  const [shellVerified, setShellVerified] = useState(false);
  const [initialSidebarIntent, setInitialSidebarIntent] = useState<{
    request: number;
    signal?: AbortSignal;
  } | null>(null);
  const contextRef = useRef(c);
  const shellGeneration = useRef(0);
  contextRef.current = c;
  const filterRef = useRef(c.filter);
  filterRef.current = c.filter;

  const loadSidebar = useCallback(
    async (signal?: AbortSignal, ownsCurrent?: () => boolean) => {
      const request = shellGeneration.current;
      const isCurrent =
        ownsCurrent ??
        (() => request === shellGeneration.current && !signal?.aborted);
      const current = contextRef.current;
      const calls: Promise<unknown>[] = [
        apiClient.calendarViews({ signal }).then(({ items }) => {
          if (isCurrent()) current.setViews(items);
        }),
        collectRequestPages((cursor) =>
          apiClient.calendarRequests(
            { cursor, limit: CALENDAR_PAGE_LIMIT },
            { signal },
          ),
        )
          .then((result) => {
            if (!isCurrent()) return;
            const pending = result.items.filter(({ state }) =>
              ["pending", "changes_requested"].includes(state),
            );
            current.setRequests(pending);
            current.setSelectedRequest((selected) => {
              if (!selected) return null;
              const refreshed =
                pending.find(({ id }) => id === selected.id) ?? null;
              if (refreshed !== null && refreshed.version < selected.version)
                return selected;
              if (refreshed?.version !== selected.version)
                current.setRequestConflict(null);
              return refreshed;
            });
            if (result.warning) current.setActionMessage(result.warning);
          })
          .catch((requestError: unknown) => {
            if (
              isCurrent() &&
              (requestError as { name?: string }).name !== "AbortError"
            )
              current.setActionError(
                `Could not load the complete request queue: ${formatApiError(requestError)}`,
              );
            throw requestError;
          }),
        apiClient
          .calendarReminderPreferences({ signal })
          .then(({ preferences }) => {
            if (isCurrent()) current.setPreferences(preferences);
          }),
      ];
      if (current.hasParentGrant) {
        calls.push(
          apiClient
            .calendarDisplays({ signal })
            .then(({ items }) => {
              if (isCurrent()) current.setDisplays(items);
            })
            .catch((displayError: unknown) => {
              if (
                isCurrent() &&
                displayError instanceof ApiClientError &&
                displayError.status === 403
              ) {
                current.setDisplays([]);
                current.setDisplayOpen(false);
                return;
              }
              throw displayError;
            }),
        );
      }
      const results = await Promise.allSettled(calls);
      if (!isCurrent()) return false;
      const accessLoss = results.some(
        (result) =>
          result.status === "rejected" &&
          result.reason instanceof ApiClientError &&
          [401, 403].includes(result.reason.status),
      );
      if (accessLoss) {
        shellGeneration.current += 1;
        current.handleAccessLoss();
        return false;
      }
      return results.every((result) => result.status === "fulfilled");
    },
    [],
  );

  const loadShell = useCallback(
    async (signal?: AbortSignal, deferInitialSidebar = false) => {
      const current = contextRef.current;
      const request = ++shellGeneration.current;
      const isCurrent = () =>
        request === shellGeneration.current && !signal?.aborted;
      setShellVerified(false);
      try {
        const response = await apiClient.calendarMembers({ signal });
        if (!isCurrent()) return false;
        current.setMemberError(null);
        const reconciled = reconcileCalendarFilterMembers(
          filterRef.current,
          response.members,
        );
        current.setMembers(response.members);
        current.setTimezone(response.timezone);
        current.setFilterBlocked(reconciled.intentionally_empty);
        if (reconciled.missing_member_ids.length > 0) {
          current.setFilterState(reconciled.filter);
          current.setActionMessage(
            "A person in this saved filter is no longer available. No one was added automatically.",
          );
        }
        if (deferInitialSidebar) {
          setInitialSidebarIntent({ request, signal });
          return false;
        }
        const sidebarComplete = await loadSidebar(signal, isCurrent);
        if (isCurrent()) setShellVerified(sidebarComplete);
        return sidebarComplete;
      } catch (loadError: unknown) {
        if (!isCurrent()) return false;
        if ((loadError as { name?: string }).name === "AbortError")
          return false;
        if (
          loadError instanceof ApiClientError &&
          [401, 403].includes(loadError.status)
        ) {
          shellGeneration.current += 1;
          current.handleAccessLoss();
        }
        current.setMemberError(
          `Could not load calendar members: ${formatApiError(loadError)}`,
        );
        return false;
      }
    },
    [loadSidebar],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadShell(controller.signal, true);
    return () => controller.abort();
  }, [c.sessionKey, loadShell]);

  useEffect(() => {
    if (!initialSidebarIntent) return;
    setInitialSidebarIntent(null);
    const { request, signal } = initialSidebarIntent;
    const isCurrent = () =>
      request === shellGeneration.current && !signal?.aborted;
    if (!isCurrent()) return;
    void loadSidebar(signal, isCurrent).then((sidebarComplete) => {
      if (isCurrent()) setShellVerified(sidebarComplete);
    });
  }, [initialSidebarIntent, loadSidebar]);

  const reloadCalendar = useCallback(async () => {
    const current = contextRef.current;
    const request = ++shellGeneration.current;
    const isCurrent = () => request === shellGeneration.current;
    setShellVerified(false);
    current.setSearchResults(null);
    try {
      const { modules } = await apiClient.getMyModules();
      if (!isCurrent()) return;
      const grant = modules.find(({ key }) => key === "calendar");
      if (!grant || (current.expectManageGrant && grant.can_manage !== true)) {
        shellGeneration.current += 1;
        current.handleAccessLoss();
        return;
      }
      const complete = await loadShell();
      if (complete) await contextRef.current.loadRange();
    } catch (reloadError: unknown) {
      if (!isCurrent()) return;
      if (
        reloadError instanceof ApiClientError &&
        [401, 403].includes(reloadError.status)
      ) {
        shellGeneration.current += 1;
        current.handleAccessLoss();
        return;
      }
      current.setMemberError(
        `Could not refresh calendar access: ${formatApiError(reloadError)}`,
      );
    }
  }, [loadShell]);

  useEffect(() => {
    const reload = () => void reloadCalendar();
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, [reloadCalendar]);

  return {
    loadSidebar,
    reloadCalendar,
    shellVerified,
  };
}
