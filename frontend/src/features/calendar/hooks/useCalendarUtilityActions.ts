import type {
  CalendarDisplay,
  CalendarDisplayPairingDetails,
  CalendarDisplayPolicy,
  CalendarOccurrence,
  CalendarReminderPreferences,
  EventRsvpStatus,
} from "@family-manager/family-api";
import { useRef, type Dispatch, type SetStateAction } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import {
  calendarArrayBufferBase64,
  calendarBase64Key,
  calendarOperationId,
} from "../lib/calendarPageHelpers";
import { calendarPreferenceChanges } from "../lib/calendarReminderPreferences";
import type {
  CalendarEditorState,
  CalendarUndoDelete,
} from "../lib/calendarPageTypes";
import type {
  CalendarFilter,
  CalendarIcsImportPreview,
} from "@family-manager/family-api";
import type {
  CalendarImportReview,
  CalendarImportTimezoneChoices,
} from "@family-manager/family-api/models/calendar-import-review";
import { restoreConflictToken } from "../lib/calendarRestoreReview";
import { useCalendarPortabilityActions } from "./useCalendarPortabilityActions";
import { useCalendarDisplayManagementActions } from "./useCalendarDisplayManagementActions";

type Context = {
  editor: CalendarEditorState | null;
  filter: CalendarFilter;
  importPreview: CalendarIcsImportPreview | null;
  importReview: CalendarImportReview;
  importTimezoneChoices: CalendarImportTimezoneChoices;
  pairingCode: string;
  pairingDetails: CalendarDisplayPairingDetails | null;
  pairingPolicy: CalendarDisplayPolicy | null;
  pairingDeviceName: string;
  pairingPreviewCurrent: boolean;
  pairingApprovalConfirmed: boolean;
  preferences: CalendarReminderPreferences | null;
  range: { start: string; end: string };
  selectedOccurrence: CalendarOccurrence | null;
  timezone: string;
  undoDelete: CalendarUndoDelete | null;
  restoreWritable: boolean;
  restoreAuthorityKey: string;
  closeDetail: () => void;
  loadRange: () => Promise<unknown>;
  onAccessChanged: () => void;
  setActionError: Dispatch<SetStateAction<string | null>>;
  setActionMessage: Dispatch<SetStateAction<string | null>>;
  setBusyAction: Dispatch<SetStateAction<boolean>>;
  setDisplays: Dispatch<SetStateAction<CalendarDisplay[]>>;
  setEditor: Dispatch<SetStateAction<CalendarEditorState | null>>;
  setEditorBusy: Dispatch<SetStateAction<boolean>>;
  setEditorError: Dispatch<SetStateAction<string | null>>;
  setImportPreview: Dispatch<SetStateAction<CalendarIcsImportPreview | null>>;
  setImportReview: Dispatch<SetStateAction<CalendarImportReview>>;
  setImportTimezoneChoices: Dispatch<
    SetStateAction<CalendarImportTimezoneChoices>
  >;
  setPairingCode: Dispatch<SetStateAction<string>>;
  setPairingDetails: Dispatch<
    SetStateAction<CalendarDisplayPairingDetails | null>
  >;
  setPairingPolicy: Dispatch<SetStateAction<CalendarDisplayPolicy | null>>;
  setPairingDeviceName: Dispatch<SetStateAction<string>>;
  setPairingPreviewCurrent: Dispatch<SetStateAction<boolean>>;
  setPairingApprovalConfirmed: Dispatch<SetStateAction<boolean>>;
  setPreferences: Dispatch<SetStateAction<CalendarReminderPreferences | null>>;
  setSelectedEvent: Dispatch<
    SetStateAction<import("@family-manager/family-api").CalendarEvent | null>
  >;
  setUndoDelete: Dispatch<SetStateAction<CalendarUndoDelete | null>>;
};

export function useCalendarUtilityActions(c: Context) {
  const restoreInFlight = useRef(false);
  const restoreAuthority = useRef({
    key: c.restoreAuthorityKey,
    writable: c.restoreWritable,
  });
  restoreAuthority.current = {
    key: c.restoreAuthorityKey,
    writable: c.restoreWritable,
  };
  const portability = useCalendarPortabilityActions(c);
  const displayManagement = useCalendarDisplayManagementActions(c);
  async function savePreferences(): Promise<void> {
    if (!c.preferences) return;
    c.setBusyAction(true);
    c.setActionError(null);
    try {
      const p = c.preferences;
      const saved = await apiClient.calendarReminderPreferencesUpdate({
        operation_id: calendarOperationId("preferences"),
        expected_version: p.version,
        changes: calendarPreferenceChanges(p),
      });
      c.setPreferences(saved.result);
      c.setActionMessage("Calendar reminder settings saved.");
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.status === 409) {
        try {
          const fresh = await apiClient.calendarReminderPreferences();
          c.setPreferences(fresh.preferences);
          c.setActionError(
            "Reminder settings changed in another session. The latest settings were loaded; review them before saving again.",
          );
        } catch (refreshError: unknown) {
          c.setActionError(
            `Could not refresh changed reminder settings: ${formatApiError(refreshError)}`,
          );
        }
      } else {
        c.setActionError(`Could not save reminders: ${formatApiError(error)}`);
      }
    } finally {
      c.setBusyAction(false);
    }
  }

  async function setCalendarBrowserPush(enabled: boolean): Promise<void> {
    if (!c.preferences) return;
    const preferenceVersion = c.preferences.version;
    c.setBusyAction(true);
    c.setActionError(null);
    try {
      if (enabled) {
        if (!("Notification" in window) || !("serviceWorker" in navigator)) {
          const saved = await apiClient.calendarReminderPreferencesUpdate({
            operation_id: calendarOperationId("calendar-push-unavailable"),
            expected_version: preferenceVersion,
            changes: { browser_push_state: "unavailable" },
          });
          mergeCalendarChannelState(saved.result);
          throw new Error("This browser does not support push notifications.");
        }
        const permission =
          Notification.permission === "granted"
            ? "granted"
            : await Notification.requestPermission();
        if (permission !== "granted") {
          const saved = await apiClient.calendarReminderPreferencesUpdate({
            operation_id: calendarOperationId("calendar-push-denied"),
            expected_version: preferenceVersion,
            changes: { browser_push_state: "permission_denied" },
          });
          mergeCalendarChannelState(saved.result);
          throw new Error("Browser notification permission was not granted.");
        }
        const config = await apiClient.getPushConfig();
        if (!config.vapid_public_key)
          throw new Error(
            "Push notifications are not configured on the server.",
          );
        const registration = await navigator.serviceWorker.ready;
        let subscription = await registration.pushManager.getSubscription();
        subscription ??= await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: calendarBase64Key(
            config.vapid_public_key,
          ) as BufferSource,
        });
        const serialized = subscription.toJSON() as {
          endpoint?: string;
          keys?: { p256dh?: string; auth?: string };
        };
        const p256dh =
          serialized.keys?.p256dh ??
          calendarArrayBufferBase64(subscription.getKey("p256dh"));
        const auth =
          serialized.keys?.auth ??
          calendarArrayBufferBase64(subscription.getKey("auth"));
        await apiClient.createPushSubscription({
          endpoint: serialized.endpoint ?? subscription.endpoint,
          keys: { p256dh, auth },
          device_label: "This browser",
        });
      }
      const saved = await apiClient.calendarReminderPreferencesUpdate({
        operation_id: calendarOperationId("calendar-push"),
        expected_version: preferenceVersion,
        changes: { browser_push_state: enabled ? "enabled" : "disabled" },
      });
      mergeCalendarChannelState(saved.result);
      c.setActionMessage(
        `Calendar browser alerts ${enabled ? "enabled" : "disabled"}. Chore notification consent was not changed.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.status === 409) {
        try {
          const fresh = await apiClient.calendarReminderPreferences();
          mergeCalendarChannelState(fresh.preferences);
          c.setActionError(
            "Calendar alert consent changed in another session. Channel state was refreshed; your unsaved reminder choices were kept.",
          );
        } catch (refreshError: unknown) {
          c.setActionError(
            `Could not refresh Calendar alert consent: ${formatApiError(refreshError)}`,
          );
        }
      } else {
        c.setActionError(
          `Could not ${enabled ? "enable" : "disable"} Calendar browser alerts: ${formatApiError(error)}`,
        );
      }
    } finally {
      c.setBusyAction(false);
    }
  }

  function mergeCalendarChannelState(saved: CalendarReminderPreferences): void {
    c.setPreferences((current) =>
      current
        ? {
            ...current,
            version: saved.version,
            channel_states: saved.channel_states,
          }
        : current,
    );
  }

  async function deleteEvent(): Promise<void> {
    if (
      !c.selectedOccurrence ||
      !window.confirm("Move this event to the recoverable trash?")
    )
      return;
    c.setBusyAction(true);
    try {
      const event = c.selectedOccurrence;
      const removed = await apiClient.calendarDelete(event.event_id, {
        operation_id: calendarOperationId("delete"),
        expected_version: event.event_version,
        edit_scope: "occurrence",
        original_occurrence_key: event.original_occurrence_key,
      });
      c.setUndoDelete({
        restore: {
          event_id: removed.result.event_id,
          expected_version: removed.result.version,
          edit_scope: removed.result.edit_scope,
          original_occurrence_key: removed.result.original_occurrence_key,
        },
        recoverableUntil: removed.result.recoverable_until,
        operationId: calendarOperationId("restore"),
      });
      c.closeDetail();
      await c.loadRange();
      c.setActionMessage("Event moved to trash.");
    } catch (error: unknown) {
      c.setActionError(
        `Could not move event to trash: ${formatApiError(error)}`,
      );
    } finally {
      c.setBusyAction(false);
    }
  }

  async function restoreEvent(decision?: "approve" | "cancel"): Promise<void> {
    if (!c.undoDelete || !c.restoreWritable || restoreInFlight.current) return;
    if (decision === "cancel") {
      c.setUndoDelete((current) =>
        current ? { ...current, conflictToken: undefined } : current,
      );
      return;
    }
    if (c.undoDelete.conflictToken && decision !== "approve") return;
    if (Date.parse(c.undoDelete.recoverableUntil) <= Date.now()) {
      c.setUndoDelete(null);
      c.setActionError("This item has expired and cannot be restored.");
      return;
    }
    const authorityKey = c.restoreAuthorityKey;
    const recovery = c.undoDelete;
    restoreInFlight.current = true;
    c.setBusyAction(true);
    try {
      await apiClient.calendarRestore(recovery.restore.event_id, {
        operation_id: recovery.operationId,
        expected_version: recovery.restore.expected_version,
        edit_scope: recovery.restore.edit_scope,
        ...(recovery.restore.original_occurrence_key
          ? {
              original_occurrence_key: recovery.restore.original_occurrence_key,
            }
          : {}),
        ...(decision === "approve" && recovery.conflictToken
          ? { conflict_acknowledgement_token: recovery.conflictToken }
          : {}),
      });
      if (
        restoreAuthority.current.key !== authorityKey ||
        !restoreAuthority.current.writable
      )
        return;
      c.setUndoDelete(null);
      await c.loadRange();
      c.setActionMessage("Event restored.");
    } catch (error: unknown) {
      if (
        restoreAuthority.current.key !== authorityKey ||
        !restoreAuthority.current.writable
      )
        return;
      const token =
        error instanceof ApiClientError ? restoreConflictToken(error) : null;
      if (token && decision !== "approve") {
        c.setUndoDelete((current) =>
          current?.operationId === recovery.operationId
            ? {
                ...current,
                conflictToken: token,
                operationId: calendarOperationId("restore-reviewed"),
              }
            : current,
        );
        c.setActionError(null);
      } else if (error instanceof ApiClientError && error.status === 409) {
        if (error.code === "stale_version") c.setUndoDelete(null);
        else
          c.setUndoDelete((current) =>
            current
              ? {
                  ...current,
                  conflictToken: undefined,
                  operationId: calendarOperationId("restore-review"),
                }
              : current,
          );
        c.setActionError(
          error.code === "stale_version"
            ? "This item changed or has new conflicts and can no longer be restored from this Undo."
            : "The restore review changed. Choose Undo again for a fresh review.",
        );
      } else if (
        error instanceof ApiClientError &&
        [401, 403, 404].includes(error.status)
      ) {
        c.setUndoDelete(null);
        c.setActionError(
          "This item is expired or no longer available to restore.",
        );
        if ([401, 403].includes(error.status)) c.onAccessChanged();
      } else {
        c.setActionError(`Could not restore event: ${formatApiError(error)}`);
      }
    } finally {
      restoreInFlight.current = false;
      c.setBusyAction(false);
    }
  }

  async function deleteFromEditor(input: {
    expected_version: number;
    edit_scope: "occurrence" | "following" | "series";
    original_occurrence_key?: string;
  }): Promise<void> {
    if (!c.editor?.event) return;
    const occurrenceKey =
      input.original_occurrence_key ??
      c.editor.occurrence?.original_occurrence_key;
    if (input.edit_scope !== "series" && !occurrenceKey) {
      const message =
        "Choose a real recurring occurrence before deleting this scope.";
      c.setEditorError(message);
      throw new Error(message);
    }
    c.setEditorBusy(true);
    c.setEditorError(null);
    try {
      const removed = await apiClient.calendarDelete(c.editor.event.id, {
        operation_id: calendarOperationId("delete"),
        ...input,
      });
      c.setUndoDelete({
        restore: {
          event_id: removed.result.event_id,
          expected_version: removed.result.version,
          edit_scope: removed.result.edit_scope,
          original_occurrence_key: removed.result.original_occurrence_key,
        },
        recoverableUntil: removed.result.recoverable_until,
        operationId: calendarOperationId("restore"),
      });
      c.setEditorError(null);
      c.setEditor(null);
      await c.loadRange();
      c.setActionMessage("Event moved to trash.");
    } catch (error: unknown) {
      const message = formatApiError(error);
      c.setEditorError(message);
      throw new Error(message);
    } finally {
      c.setEditorBusy(false);
    }
  }

  async function rsvp(response: EventRsvpStatus): Promise<void> {
    if (!c.selectedOccurrence) return;
    c.setBusyAction(true);
    try {
      const event = c.selectedOccurrence;
      const saved = await apiClient.calendarRsvp(event.event_id, {
        operation_id: calendarOperationId("rsvp"),
        expected_version: event.event_version,
        original_occurrence_key: event.original_occurrence_key,
        response,
      });
      c.setSelectedEvent(saved.result.event);
      await c.loadRange();
      c.setActionMessage("Your response was saved.");
    } catch (error: unknown) {
      c.setActionError(`Could not save response: ${formatApiError(error)}`);
    } finally {
      c.setBusyAction(false);
    }
  }

  return {
    approvePairing: displayManagement.approvePairing,
    commitImport: portability.commitImport,
    deleteEvent,
    deleteFromEditor,
    exportCalendar: portability.exportCalendar,
    lookupPairing: displayManagement.lookupPairing,
    refreshPairingPreview: displayManagement.refreshPairingPreview,
    previewImport: portability.previewImport,
    restoreEvent,
    revokeDisplay: displayManagement.revokeDisplay,
    rsvp,
    savePreferences,
    setCalendarBrowserPush,
    updateDisplay: displayManagement.updateDisplay,
  };
}
