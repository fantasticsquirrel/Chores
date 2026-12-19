import type {
  CalendarEvent,
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
  CalendarViewMode,
  SavedCalendarView,
} from "@family-manager/family-api";
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { SetURLSearchParams } from "react-router-dom";

import { apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import type { CalendarEditorResult, CalendarEditorSubmit } from "../editor";
import {
  calendarChildPersonalWrite,
  calendarOperationId,
  calendarRequestTargetAndProposal,
} from "../lib/calendarPageHelpers";
import {
  CalendarPagingError,
  collectCalendarPages,
  occurrenceKey,
} from "../lib/calendarPaging";
import type { CalendarEditorState } from "../lib/calendarPageTypes";
import {
  useCalendarRequestActions,
  type RequestActionContext,
} from "./useCalendarRequestActions";
type Context = RequestActionContext & {
  anchor: string;
  editor: CalendarEditorState | null;
  filter: CalendarFilter;
  filterBlocked: boolean;
  members: CalendarMember[];
  mode: CalendarViewMode;
  range: { start: string; end: string };
  role: string;
  search: string;
  timeFormat: "12h" | "24h";
  timezone: string;
  viewName: string;
  weekStart: "SU" | "MO";
  updateRoute: (date: string, view: CalendarViewMode) => void;
  setBusyAction: Dispatch<SetStateAction<boolean>>;
  setDetailError: Dispatch<SetStateAction<string | null>>;
  setDetailLoading: Dispatch<SetStateAction<boolean>>;
  setEditorBusy: Dispatch<SetStateAction<boolean>>;
  setEditorError: Dispatch<SetStateAction<string | null>>;
  setFilter: (filter: CalendarFilter) => boolean;
  setModeState: Dispatch<SetStateAction<CalendarViewMode>>;
  setSearchParams: SetURLSearchParams;
  setSearchResults: Dispatch<SetStateAction<CalendarOccurrence[] | null>>;
  setSearching: Dispatch<SetStateAction<boolean>>;
  setSelectedEvent: Dispatch<SetStateAction<CalendarEvent | null>>;
  setSelectedOccurrence: Dispatch<SetStateAction<CalendarOccurrence | null>>;
  setTimeFormat: Dispatch<SetStateAction<"12h" | "24h">>;
  setViewName: Dispatch<SetStateAction<string>>;
  setViews: Dispatch<SetStateAction<SavedCalendarView[]>>;
  setWeekStart: Dispatch<SetStateAction<"SU" | "MO">>;
  onAccessLoss: () => void;
};

export function useCalendarPlanActions(context: Context) {
  const c = context;
  const { decideRequest, reviseRequest, withdrawRequest } =
    useCalendarRequestActions(c);
  const operationIds = useRef(new Map<string, string>());
  const searchSequence = useRef(0);
  const searchAbort = useRef<AbortController | null>(null);
  function operationId(prefix: string, payload: unknown): [string, string] {
    const key = `${prefix}:${JSON.stringify(payload)}`;
    const existing = operationIds.current.get(key);
    if (existing) return [existing, key];
    const created = calendarOperationId(prefix);
    operationIds.current.set(key, created);
    return [created, key];
  }

  function finishOperation(key: string): void {
    operationIds.current.delete(key);
  }

  const searchScope = JSON.stringify({
    filter: c.filter,
    range: c.range,
    timezone: c.timezone,
  });
  useEffect(() => {
    searchSequence.current += 1;
    searchAbort.current?.abort();
  }, [searchScope]);

  function openOccurrence(occurrence: CalendarOccurrence): void {
    c.setSelectedOccurrence(occurrence);
    c.setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("event", occurrence.event_id);
        next.set("occurrence", occurrence.original_occurrence_key);
        return next;
      },
      { replace: true },
    );
  }

  function closeDetail(): void {
    c.setSelectedOccurrence(null);
    c.setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("event");
        next.delete("occurrence");
        return next;
      },
      { replace: true },
    );
  }

  async function runSearch(): Promise<void> {
    const query = c.search.trim();
    if (!query) return c.setSearchResults(null);
    if (c.filterBlocked) {
      c.setSearchResults([]);
      c.setActionError(
        "Choose an available person before searching this saved filter.",
      );
      return;
    }
    const sequence = ++searchSequence.current;
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    c.setSearching(true);
    c.setActionError(null);
    try {
      const result = await collectCalendarPages({
        load: (cursor) =>
          apiClient.calendarSearch(
            {
              q: query,
              start: c.range.start,
              end: c.range.end,
              timezone: c.timezone,
              filter: c.filter,
              cursor,
              limit: 500,
            },
            { signal: controller.signal },
          ),
        pageItems: (page) => page,
        itemKey: occurrenceKey,
      });
      if (sequence !== searchSequence.current) return;
      c.setSearchResults(result.items);
      if (result.warning) c.setActionError(result.warning);
    } catch (error: unknown) {
      if (
        sequence === searchSequence.current &&
        (error as { name?: string }).name !== "AbortError"
      ) {
        if (
          (error as { status?: number }).status === 401 ||
          (error as { status?: number }).status === 403
        ) {
          c.setSearchResults(null);
          c.onAccessLoss();
        } else if (error instanceof CalendarPagingError)
          c.setSearchResults(
            error.partialItems.filter(
              (item): item is CalendarOccurrence => "event_id" in item,
            ),
          );
        c.setActionError(`Search failed: ${formatApiError(error)}`);
      }
    } finally {
      if (sequence === searchSequence.current) c.setSearching(false);
    }
  }

  async function submitEditor(
    input: CalendarEditorSubmit,
  ): Promise<CalendarEditorResult> {
    if (!c.editor) throw new Error("The editor is no longer open.");
    if (!c.canWrite)
      throw new Error(
        "Calendar management is unavailable. Refresh your access before trying again.",
      );
    if (
      c.role === "CHILD" &&
      !input.request_action &&
      input.event.scope !== "personal"
    )
      throw new Error(
        "Shared child plans must be sent to a parent for review.",
      );
    c.setEditorBusy(true);
    c.setEditorError(null);
    try {
      if (input.request_action === "ask_to_share") {
        if (c.editor.event) {
          const requestTarget = calendarRequestTargetAndProposal(
            c.editor.event,
            c.editor.occurrence,
            input.event,
            c.members,
            input.edit_scope,
          );
          const requestPayload = {
            kind: "promote_event" as const,
            source_event_id: c.editor.event.id,
            source_event_version: c.editor.event.version,
            ...requestTarget,
          };
          const [requestOperationId, requestKey] = operationId(
            "share",
            requestPayload,
          );
          await apiClient.calendarRequestCreate({
            operation_id: requestOperationId,
            ...requestPayload,
          });
          finishOperation(requestKey);
          await c.loadSidebar();
          c.setActionMessage("Your existing plan was sent for parent review.");
          return {
            event: c.editor.event,
            occurrence: c.editor.occurrence,
            affected_dates: [],
          };
        }
        const personalWrite = calendarChildPersonalWrite(
          input.event,
          c.members,
        );
        const personalPayload = {
          event: personalWrite,
          conflict_acknowledgement_token: input.conflict_acknowledgement_token,
        };
        const [personalOperationId, personalKey] = operationId(
          "personal",
          personalPayload,
        );
        const created = await apiClient.calendarCreate({
          operation_id: personalOperationId,
          ...personalPayload,
        });
        const requestTarget = calendarRequestTargetAndProposal(
          created.result.event,
          created.result.occurrence,
          input.event,
          c.members,
          "series",
        );
        const requestPayload = {
          kind: "promote_event",
          source_event_id: created.result.event.id,
          source_event_version: created.result.event.version,
          ...requestTarget,
        } as const;
        const [requestOperationId, requestKey] = operationId(
          "share",
          requestPayload,
        );
        await apiClient.calendarRequestCreate({
          operation_id: requestOperationId,
          ...requestPayload,
        });
        finishOperation(personalKey);
        finishOperation(requestKey);
        await Promise.all([c.loadRange(), c.loadSidebar()]);
        c.setActionMessage(
          "Your plan was saved privately and sent to your parents for review.",
        );
        return {
          event: created.result.event,
          occurrence: created.result.occurrence,
          affected_dates: created.affected_dates,
        };
      }
      if (input.request_action === "request_change" && c.editor.event) {
        const promotePersonalPlan =
          c.role === "CHILD" && c.editor.event.scope === "personal";
        const requestTarget = calendarRequestTargetAndProposal(
          c.editor.event,
          c.editor.occurrence,
          input.event,
          c.members,
          input.edit_scope,
        );
        const requestPayload = {
          kind: promotePersonalPlan
            ? ("promote_event" as const)
            : ("change_event" as const),
          source_event_id: c.editor.event.id,
          source_event_version: c.editor.event.version,
          ...requestTarget,
        } as const;
        const [requestOperationId, requestKey] = operationId(
          "change",
          requestPayload,
        );
        await apiClient.calendarRequestCreate({
          operation_id: requestOperationId,
          ...requestPayload,
        });
        finishOperation(requestKey);
        await c.loadSidebar();
        c.setActionMessage(
          promotePersonalPlan
            ? "Your existing plan was sent to your parents for review."
            : "Your change request was sent for review. The shared plan stays in place until it is approved.",
        );
        return {
          event: c.editor.event,
          occurrence: c.editor.occurrence,
          affected_dates: [],
        };
      }
      if (c.editor.mode === "edit" && c.editor.event) {
        const updatePayload = {
          expected_version: input.expected_version ?? c.editor.event.version,
          edit_scope: input.edit_scope ?? "series",
          original_occurrence_key: input.original_occurrence_key,
          changes: input.changes ?? input.event,
          conflict_acknowledgement_token: input.conflict_acknowledgement_token,
        };
        const [updateOperationId, updateKey] = operationId(
          "update",
          updatePayload,
        );
        const saved = await apiClient.calendarUpdate(c.editor.event.id, {
          operation_id: updateOperationId,
          ...updatePayload,
        });
        finishOperation(updateKey);
        await c.loadRange();
        return {
          event: saved.result.event,
          occurrence: saved.result.occurrence,
          affected_dates: saved.affected_dates,
        };
      }
      if (c.editor.mode === "duplicate" && c.editor.event) {
        const duplicatePayload = {
          expected_version: c.editor.event.version,
          original_occurrence_key: c.editor.occurrence?.original_occurrence_key,
          time: input.event.time,
          title: input.event.title,
        };
        const [duplicateOperationId, duplicateKey] = operationId(
          "duplicate",
          duplicatePayload,
        );
        const saved = await apiClient.calendarDuplicate(c.editor.event.id, {
          operation_id: duplicateOperationId,
          ...duplicatePayload,
        });
        finishOperation(duplicateKey);
        await c.loadRange();
        return {
          event: saved.result.event,
          occurrence: saved.result.occurrence,
          affected_dates: saved.affected_dates,
        };
      }
      const createPayload = {
        event: input.event,
        conflict_acknowledgement_token: input.conflict_acknowledgement_token,
      };
      const [createOperationId, createKey] = operationId(
        "create",
        createPayload,
      );
      const saved = await apiClient.calendarCreate({
        operation_id: createOperationId,
        ...createPayload,
      });
      finishOperation(createKey);
      await c.loadRange();
      return {
        event: saved.result.event,
        occurrence: saved.result.occurrence,
        affected_dates: saved.affected_dates,
      };
    } catch (error: unknown) {
      const message = formatApiError(error);
      c.setEditorError(message);
      throw error instanceof Error ? error : new Error(message);
    } finally {
      c.setEditorBusy(false);
    }
  }

  async function saveView(): Promise<void> {
    if (c.filterBlocked) {
      c.setActionError("Choose available people before saving this view.");
      return;
    }
    if (!c.canWrite) {
      c.setActionError(
        "Calendar management access is required to save a view.",
      );
      return;
    }
    c.setBusyAction(true);
    try {
      const saved = await apiClient.calendarViewCreate({
        operation_id: calendarOperationId("view"),
        name: c.viewName.trim(),
        mode: c.mode,
        timezone: c.timezone,
        week_start: c.weekStart,
        time_format: c.timeFormat,
        filter: c.filter,
      });
      c.setViews((current) => [...current, saved.result]);
      c.setViewName("");
      c.setActionMessage("Saved view created.");
    } catch (error: unknown) {
      c.setActionError(`Could not save view: ${formatApiError(error)}`);
    } finally {
      c.setBusyAction(false);
    }
  }

  function applyView(view: SavedCalendarView): void {
    c.setModeState(view.mode);
    c.setWeekStart(view.week_start);
    c.setTimeFormat(view.time_format);
    const filterBlocked = c.setFilter(view.filter);
    c.updateRoute(c.anchor, view.mode);
    if (!filterBlocked) c.setActionMessage(`Applied “${view.name}”.`);
  }

  async function deleteView(view: SavedCalendarView): Promise<void> {
    if (!c.canWrite) {
      c.setActionError(
        "Calendar management access is required to delete a saved view.",
      );
      return;
    }
    c.setBusyAction(true);
    try {
      await apiClient.calendarViewDelete(view.id, {
        operation_id: calendarOperationId("view-delete"),
        expected_version: view.version,
      });
      c.setViews((current) => current.filter(({ id }) => id !== view.id));
      c.setActionMessage(`Deleted saved view “${view.name}”.`);
    } catch (error: unknown) {
      c.setActionError(`Could not delete saved view: ${formatApiError(error)}`);
    } finally {
      c.setBusyAction(false);
    }
  }

  return {
    applyView,
    closeDetail,
    decideRequest,
    deleteView,
    openOccurrence,
    reviseRequest,
    runSearch,
    saveView,
    submitEditor,
    withdrawRequest,
  };
}
