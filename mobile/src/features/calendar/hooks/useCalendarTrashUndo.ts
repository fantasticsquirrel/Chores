import type { CalendarTrashRestore } from "@family-manager/family-api/models";
import { useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api/client";
import { formatError } from "../../../utils/format";
import { newOperationId } from "../editor/editorState";
import { restoreConflictToken } from "../lib/calendarRestoreReview";

export type CalendarDeleteRecovery = {
  restore: CalendarTrashRestore;
  recoverableUntil: string;
  operationId: string;
  conflictToken?: string;
};

export function useCalendarTrashUndo({
  actorKey,
  authorized,
  writeReady,
  onAccessRevoked,
  onRestored,
}: {
  actorKey: string;
  authorized: boolean;
  writeReady: boolean;
  onAccessRevoked: () => void;
  onRestored: () => Promise<unknown>;
}) {
  const [recovery, setRecovery] = useState<CalendarDeleteRecovery | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);
  const authority = useRef({ actorKey, writeReady });
  authority.current = { actorKey, writeReady };

  useEffect(() => {
    setRecovery(null);
    setError(null);
    setBusy(false);
  }, [actorKey]);

  useEffect(() => {
    if (authorized) return;
    setRecovery(null);
    setError(null);
  }, [authorized]);

  function remember(input: Omit<CalendarDeleteRecovery, "operationId">): void {
    setRecovery({ ...input, operationId: newOperationId() });
    setError(null);
  }

  async function undo(approveConflict = false): Promise<void> {
    if (!recovery || !writeReady || active.current) return;
    if (recovery.conflictToken && !approveConflict) return;
    if (Date.parse(recovery.recoverableUntil) <= Date.now()) {
      setRecovery(null);
      setError("This item has expired and cannot be restored.");
      return;
    }
    const recoveryAttempt = recovery;
    const authorityKey = actorKey;
    active.current = true;
    setBusy(true);
    setError(null);
    try {
      await apiClient.calendarRestore(recoveryAttempt.restore.event_id, {
        operation_id: recoveryAttempt.operationId,
        expected_version: recoveryAttempt.restore.expected_version,
        edit_scope: recoveryAttempt.restore.edit_scope,
        ...(recoveryAttempt.restore.original_occurrence_key
          ? {
              original_occurrence_key:
                recoveryAttempt.restore.original_occurrence_key,
            }
          : {}),
        ...(approveConflict && recoveryAttempt.conflictToken
          ? {
              conflict_acknowledgement_token: recoveryAttempt.conflictToken,
            }
          : {}),
      });
      if (
        authority.current.actorKey !== authorityKey ||
        !authority.current.writeReady
      )
        return;
      setRecovery(null);
      await onRestored();
    } catch (caught) {
      if (
        authority.current.actorKey !== authorityKey ||
        !authority.current.writeReady
      )
        return;
      const token =
        caught instanceof ApiClientError ? restoreConflictToken(caught) : null;
      if (token && !approveConflict) {
        setRecovery((current) =>
          current?.operationId === recoveryAttempt.operationId
            ? {
                ...current,
                conflictToken: token,
                operationId: newOperationId(),
              }
            : current,
        );
      } else if (caught instanceof ApiClientError && caught.status === 409) {
        if (caught.code === "stale_version") setRecovery(null);
        else
          setRecovery((current) =>
            current
              ? {
                  ...current,
                  conflictToken: undefined,
                  operationId: newOperationId(),
                }
              : current,
          );
        setError(
          caught.code === "stale_version"
            ? "This item changed or has new conflicts and can no longer be restored from this Undo."
            : "The restore review changed. Choose Undo again for a fresh review.",
        );
      } else if (
        caught instanceof ApiClientError &&
        [401, 403, 404].includes(caught.status)
      ) {
        setRecovery(null);
        setError("This item is expired or no longer available to restore.");
        if ([401, 403].includes(caught.status)) onAccessRevoked();
      } else {
        setError(`Could not restore event: ${formatError(caught)}`);
      }
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function cancelReview(): void {
    setRecovery((current) =>
      current ? { ...current, conflictToken: undefined } : current,
    );
  }

  return { busy, cancelReview, error, recovery, remember, undo };
}
