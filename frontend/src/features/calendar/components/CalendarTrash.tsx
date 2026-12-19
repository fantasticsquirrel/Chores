import type { CalendarTrashItem } from "@family-manager/family-api";
import { useEffect, useRef, useState, type ReactElement } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { calendarOperationId } from "../lib/calendarPageHelpers";
import { restoreConflictToken } from "../lib/calendarRestoreReview";
import type { CalendarUndoDelete } from "../lib/calendarPageTypes";
import { CalendarDialog } from "./CalendarDialog";

type Props = {
  canManage: boolean;
  canUndo: boolean;
  sessionKey: string;
  undo: CalendarUndoDelete | null;
  undoBusy: boolean;
  onUndo: (decision?: "approve" | "cancel") => void;
  onChanged: () => Promise<unknown>;
  onAccessLoss: () => void;
};

function scopeLabel(scope: CalendarTrashItem["edit_scope"]): string {
  if (scope === "occurrence") return "This event";
  if (scope === "following") return "This and following";
  return "Entire series";
}

function isExpired(item: CalendarTrashItem): boolean {
  return Date.parse(item.recoverable_until) <= Date.now();
}

export function CalendarTrash(props: Props): ReactElement | null {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<CalendarTrashItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{
    item: CalendarTrashItem;
    conflictToken: string;
    operationId: string;
  } | null>(null);
  const generation = useRef(0);
  const restoreOperations = useRef(new Map<string, string>());
  const restoreActive = useRef(false);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
      generation.current += 1;
    },
    [],
  );

  useEffect(() => {
    generation.current += 1;
    setOpen(false);
    setItems([]);
    setCursor(null);
    setError(null);
    setReview(null);
    restoreOperations.current.clear();
  }, [props.sessionKey]);

  useEffect(() => {
    if (props.canManage) return;
    generation.current += 1;
    setOpen(false);
    setItems([]);
    setCursor(null);
    setError(null);
    setReview(null);
  }, [props.canManage]);

  async function load(
    nextCursor: string | null,
    append = false,
  ): Promise<void> {
    const request = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const page = await apiClient.calendarTrash({
        limit: 25,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      });
      if (request !== generation.current) return;
      setItems((current) =>
        append ? [...current, ...page.items] : page.items,
      );
      setCursor(page.next_cursor);
    } catch (caught: unknown) {
      if (request !== generation.current) return;
      if (
        caught instanceof ApiClientError &&
        [401, 403].includes(caught.status)
      ) {
        setItems([]);
        setCursor(null);
        props.onAccessLoss();
      }
      setError(`Could not load trash: ${formatApiError(caught)}`);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }

  async function restore(
    item: CalendarTrashItem,
    approval?: { conflictToken: string; operationId: string },
  ): Promise<void> {
    if (restoreActive.current) return;
    if (isExpired(item)) {
      setError("This item has expired. Refreshing Trash without restoring it.");
      await load(null);
      return;
    }
    const signature = JSON.stringify(item.restore);
    const operationId =
      approval?.operationId ??
      restoreOperations.current.get(signature) ??
      calendarOperationId("trash-restore");
    restoreOperations.current.set(signature, operationId);
    const requestGeneration = generation.current;
    restoreActive.current = true;
    setRestoringId(item.event_id);
    setError(null);
    try {
      await apiClient.calendarRestore(item.restore.event_id, {
        operation_id: operationId,
        expected_version: item.restore.expected_version,
        edit_scope: item.restore.edit_scope,
        ...(item.restore.original_occurrence_key
          ? { original_occurrence_key: item.restore.original_occurrence_key }
          : {}),
        ...(approval
          ? { conflict_acknowledgement_token: approval.conflictToken }
          : {}),
      });
      if (requestGeneration !== generation.current) return;
      restoreOperations.current.delete(signature);
      setReview(null);
      await props.onChanged();
      await load(null);
    } catch (caught: unknown) {
      if (requestGeneration !== generation.current) return;
      const token =
        caught instanceof ApiClientError ? restoreConflictToken(caught) : null;
      if (token && !approval) {
        setReview({
          item,
          conflictToken: token,
          operationId: calendarOperationId("trash-restore-reviewed"),
        });
      } else if (caught instanceof ApiClientError && caught.status === 409) {
        setReview(null);
        restoreOperations.current.delete(signature);
        await load(null);
        setError(
          caught.code === "stale_version"
            ? "This item changed or has new conflicts and is no longer available from this list. Trash was refreshed."
            : "The restore review changed. Trash was refreshed; select Restore again for a fresh review.",
        );
      } else if (
        caught instanceof ApiClientError &&
        [401, 403, 404].includes(caught.status)
      ) {
        if ([401, 403].includes(caught.status)) {
          generation.current += 1;
          setItems([]);
          setCursor(null);
          setReview(null);
          props.onAccessLoss();
        } else await load(null);
        setError(
          caught.status === 404
            ? "This item is expired or no longer available to restore. Trash was refreshed."
            : "This item is no longer available to restore.",
        );
      } else {
        setError(`Could not restore event: ${formatApiError(caught)}`);
      }
    } finally {
      restoreActive.current = false;
      if (mounted.current) setRestoringId(null);
    }
  }

  function cancelReview(): void {
    if (review)
      restoreOperations.current.delete(JSON.stringify(review.item.restore));
    setReview(null);
  }

  if (!props.canManage && !props.canUndo) return null;
  return (
    <>
      {props.canUndo && props.undo ? (
        <div className="calendar-undo" role="status">
          {props.undo.conflictToken ? (
            <>
              This deleted item ({scopeLabel(props.undo.restore.edit_scope)})
              may overlap another plan. Restore only if you accept that risk.{" "}
              <button
                type="button"
                disabled={props.undoBusy}
                onClick={() => props.onUndo("approve")}
              >
                Restore anyway
              </button>{" "}
              <button type="button" onClick={() => props.onUndo("cancel")}>
                Cancel
              </button>
            </>
          ) : (
            <>
              Event is recoverable until{" "}
              {new Date(props.undo.recoverableUntil).toLocaleString()}.{" "}
              <button
                type="button"
                disabled={props.undoBusy}
                onClick={() => props.onUndo()}
              >
                Undo
              </button>
            </>
          )}
        </div>
      ) : null}
      {props.canManage ? (
        <div
          className="calendar-context-tools"
          role="group"
          aria-label="Calendar tools"
        >
          <span>Tools</span>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => {
              setOpen(true);
              void load(null);
            }}
          >
            Trash
          </button>
        </div>
      ) : null}
      {open ? (
        <CalendarDialog
          title="Calendar trash"
          eyebrow="Recoverable for 30 days"
          onClose={() => setOpen(false)}
        >
          {error ? (
            <p
              className="calendar-callout calendar-callout--error"
              role="alert"
            >
              {error}
            </p>
          ) : null}
          {loading && items.length === 0 ? <p>Loading trash…</p> : null}
          {!loading && items.length === 0 ? <p>Trash is empty.</p> : null}
          {review ? (
            <div className="calendar-callout" role="alert">
              {review.item.title} ({scopeLabel(review.item.edit_scope)}) may
              overlap another plan. Restore only if you accept that risk.
              <button
                type="button"
                disabled={restoringId !== null}
                onClick={() =>
                  void restore(review.item, {
                    conflictToken: review.conflictToken,
                    operationId: review.operationId,
                  })
                }
              >
                Restore anyway
              </button>
              <button type="button" onClick={cancelReview}>
                Cancel
              </button>
            </div>
          ) : null}
          <div className="calendar-form-stack">
            {items.map((item) => (
              <article
                key={`${item.event_id}:${item.version}`}
                className="calendar-trash-item"
              >
                <strong>{item.title}</strong>
                <span>
                  {item.occurrence_date} · {scopeLabel(item.edit_scope)}
                </span>
                <span>
                  Expires {new Date(item.recoverable_until).toLocaleString()}
                </span>
                <button
                  type="button"
                  disabled={restoringId !== null || isExpired(item)}
                  onClick={() => void restore(item)}
                >
                  Restore {item.title}
                </button>
              </article>
            ))}
          </div>
          {cursor ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => void load(cursor, true)}
            >
              Load more
            </button>
          ) : null}
        </CalendarDialog>
      ) : null}
    </>
  );
}
