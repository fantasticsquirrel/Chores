import type {
  CalendarFilter,
  CalendarIcsImportPreview,
} from "@family-manager/family-api";
import {
  CALENDAR_ICS_MAX_BYTES,
  calendarImportSelectionFingerprint,
  calendarImportSelections,
  initialCalendarImportReview,
  type CalendarImportReview,
  type CalendarImportTimezoneChoices,
} from "@family-manager/family-api/models/calendar-import-review";
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { calendarOperationId } from "../lib/calendarPageHelpers";
import { useAuth } from "../../../auth/useAuth";
import { notifyCalendarExportConsentRefresh } from "./useCalendarExportConsent";

type Context = {
  filter: CalendarFilter;
  importPreview: CalendarIcsImportPreview | null;
  importReview: CalendarImportReview;
  importTimezoneChoices: CalendarImportTimezoneChoices;
  range: { start: string; end: string };
  timezone: string;
  loadRange: () => Promise<unknown>;
  onAccessChanged: () => void;
  setActionError: Dispatch<SetStateAction<string | null>>;
  setActionMessage: Dispatch<SetStateAction<string | null>>;
  setBusyAction: Dispatch<SetStateAction<boolean>>;
  setImportPreview: Dispatch<SetStateAction<CalendarIcsImportPreview | null>>;
  setImportReview: Dispatch<SetStateAction<CalendarImportReview>>;
  setImportTimezoneChoices: Dispatch<
    SetStateAction<CalendarImportTimezoneChoices>
  >;
};

function importFailureMessage(error: unknown): string {
  if (error instanceof ApiClientError && error.status === 403) {
    return "Calendar import access changed. Nothing was imported. Refresh account access before trying again.";
  }
  if (
    error instanceof ApiClientError &&
    (error.status === 404 || error.status === 409)
  ) {
    return "This import preview is no longer valid or changed on the server. Nothing was imported; choose the file again for a fresh review.";
  }
  return `Could not import plans: ${formatApiError(error)}`;
}

export function useCalendarPortabilityActions(c: Context) {
  const { user } = useAuth();
  const exportRequest = useRef<AbortController | null>(null);
  const sessionKey = `${user?.household_id ?? "none"}:${user?.id ?? "none"}`;
  const commitOperation = useRef<{
    fingerprint: string;
    operationId: string;
  } | null>(null);

  useEffect(() => {
    exportRequest.current?.abort();
    exportRequest.current = null;
    return () => exportRequest.current?.abort();
  }, [sessionKey]);

  async function previewImport(file: File): Promise<void> {
    c.setActionError(null);
    c.setActionMessage(null);
    if (file.size > CALENDAR_ICS_MAX_BYTES) {
      c.setActionError("The iCalendar file is larger than 2 MiB.");
      return;
    }
    const body = new FormData();
    body.append("file", file, file.name);
    body.append("operation_id", calendarOperationId("import-preview"));
    body.append("default_timezone", c.timezone);
    c.setBusyAction(true);
    try {
      const { preview } = await apiClient.calendarImportPreview(body);
      c.setImportPreview(preview);
      c.setImportReview(initialCalendarImportReview(preview));
      c.setImportTimezoneChoices({});
      commitOperation.current = null;
      c.setActionMessage(
        "Import preview ready. Review every item before importing.",
      );
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.status === 403)
        c.onAccessChanged();
      c.setActionError(`Could not preview import: ${formatApiError(error)}`);
    } finally {
      c.setBusyAction(false);
    }
  }

  async function commitImport(): Promise<void> {
    if (!c.importPreview) return;
    c.setActionError(null);
    const selected = calendarImportSelections(
      c.importPreview,
      c.importReview,
      c.importTimezoneChoices,
    );
    if (!selected.ok) {
      c.setActionError(selected.message);
      return;
    }
    const fingerprint = calendarImportSelectionFingerprint(
      c.importPreview.id,
      selected.selections,
    );
    if (commitOperation.current?.fingerprint !== fingerprint) {
      commitOperation.current = {
        fingerprint,
        operationId: calendarOperationId("import"),
      };
    }
    c.setBusyAction(true);
    try {
      const result = await apiClient.calendarImportCommit(c.importPreview.id, {
        operation_id: commitOperation.current.operationId,
        selections: selected.selections,
      });
      c.setImportPreview(null);
      c.setImportReview({});
      c.setImportTimezoneChoices({});
      commitOperation.current = null;
      await c.loadRange();
      c.setActionMessage(
        `Imported ${result.result.created_event_ids.length} plans and updated ${result.result.updated_event_ids.length}; ${result.result.skipped_count} skipped.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.status === 403)
        c.onAccessChanged();
      c.setActionError(importFailureMessage(error));
    } finally {
      c.setBusyAction(false);
    }
  }

  async function exportCalendar(): Promise<void> {
    if (
      !window.confirm(
        "Export the visible date range with the current filters? The downloaded file cannot be revoked.",
      )
    )
      return;
    c.setBusyAction(true);
    c.setActionError(null);
    exportRequest.current?.abort();
    const controller = new AbortController();
    exportRequest.current = controller;
    try {
      const download = await apiClient.calendarExport(
        {
          operation_id: calendarOperationId("export"),
          start: c.range.start,
          end: c.range.end,
          timezone: c.timezone,
          filter: c.filter,
          include_cancelled: false,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const href = URL.createObjectURL(
        new Blob([download.bytes], { type: download.content_type }),
      );
      const link = document.createElement("a");
      link.href = href;
      link.download =
        download.filename ??
        `family-calendar-${c.range.start}-${c.range.end}.ics`;
      link.click();
      URL.revokeObjectURL(href);
      c.setActionMessage(
        "Calendar export downloaded. Downloaded files are outside Family Manager and cannot be revoked.",
      );
    } catch (error: unknown) {
      if ((error as { name?: string }).name === "AbortError") return;
      if (
        error instanceof ApiClientError &&
        error.code === "export_consent_required"
      ) {
        notifyCalendarExportConsentRefresh();
      } else if (error instanceof ApiClientError && error.status === 403) {
        c.onAccessChanged();
      }
      c.setActionError(`Could not export calendar: ${formatApiError(error)}`);
    } finally {
      if (exportRequest.current === controller) exportRequest.current = null;
      c.setBusyAction(false);
    }
  }

  return { commitImport, exportCalendar, previewImport };
}
