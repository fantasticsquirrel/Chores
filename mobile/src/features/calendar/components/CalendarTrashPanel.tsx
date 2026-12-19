import type { CalendarTrashItem } from "@family-manager/family-api/models";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { ApiClientError, apiClient } from "../../../api/client";
import { ActionButton } from "../../../components/ActionButton";
import { InlineNotice } from "../../../components/InlineNotice";
import { SectionCard } from "../../../components/SectionCard";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { formatError } from "../../../utils/format";
import { newOperationId } from "../editor/editorState";
import { restoreConflictToken } from "../lib/calendarRestoreReview";
import { calendarStyles } from "../styles";

function scopeLabel(scope: CalendarTrashItem["edit_scope"]): string {
  return scope === "occurrence"
    ? "This event"
    : scope === "following"
      ? "This and following"
      : "Entire series";
}

export function CalendarTrashPanel({
  actorKey,
  onAccessRevoked,
  onClose,
  onRestored,
}: {
  actorKey: string;
  onAccessRevoked: () => void;
  onClose: () => void;
  onRestored: () => Promise<unknown>;
}) {
  const [items, setItems] = useState<CalendarTrashItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{
    item: CalendarTrashItem;
    conflictToken: string;
    operationId: string;
  } | null>(null);
  const generation = useRef(0);
  const operations = useRef(new Map<string, string>());
  const restoreActive = useRef(false);
  const mounted = useRef(true);

  async function load(next: string | null, append = false): Promise<void> {
    const request = ++generation.current;
    setLoading(true);
    setError(null);
    setReview(null);
    try {
      const page = await apiClient.calendarTrash({
        limit: 25,
        ...(next ? { cursor: next } : {}),
      });
      if (request !== generation.current) return;
      setItems((current) =>
        append ? [...current, ...page.items] : page.items,
      );
      setCursor(page.next_cursor);
    } catch (caught) {
      if (request !== generation.current) return;
      if (
        caught instanceof ApiClientError &&
        [401, 403].includes(caught.status)
      )
        onAccessRevoked();
      setItems([]);
      setCursor(null);
      setError(`Could not load Trash: ${formatError(caught)}`);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    generation.current += 1;
    setItems([]);
    setCursor(null);
    setError(null);
    operations.current.clear();
    void load(null);
    return () => {
      mounted.current = false;
      generation.current += 1;
    };
    // actorKey is the privacy boundary for in-memory rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actorKey]);

  async function restore(
    item: CalendarTrashItem,
    approval?: { conflictToken: string; operationId: string },
  ): Promise<void> {
    if (restoreActive.current) return;
    if (Date.parse(item.recoverable_until) <= Date.now()) {
      await load(null);
      setError(
        "This item has expired. Trash was refreshed without restoring it.",
      );
      return;
    }
    const signature = JSON.stringify(item.restore);
    const operationId =
      approval?.operationId ??
      operations.current.get(signature) ??
      newOperationId();
    operations.current.set(signature, operationId);
    const requestGeneration = generation.current;
    restoreActive.current = true;
    setRestoring(item.event_id);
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
      operations.current.delete(signature);
      setReview(null);
      await onRestored();
      await load(null);
    } catch (caught) {
      if (requestGeneration !== generation.current) return;
      const token =
        caught instanceof ApiClientError ? restoreConflictToken(caught) : null;
      if (token && !approval) {
        setReview({
          item,
          conflictToken: token,
          operationId: newOperationId(),
        });
      } else if (caught instanceof ApiClientError && caught.status === 409) {
        setReview(null);
        operations.current.delete(signature);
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
          onAccessRevoked();
        } else await load(null);
        setError("This item is expired or no longer available to restore.");
      } else setError(`Could not restore event: ${formatError(caught)}`);
    } finally {
      restoreActive.current = false;
      if (mounted.current) setRestoring(null);
    }
  }

  function cancelReview(): void {
    if (review) operations.current.delete(JSON.stringify(review.item.restore));
    setReview(null);
  }

  return (
    <SectionCard
      title="Calendar trash"
      subtitle="Authorized organizers can recover events for 30 days."
    >
      {error ? <InlineNotice tone="error" message={error} /> : null}
      {loading && items.length === 0 ? (
        <Text style={shellStyles.mutedText}>Loading Trash…</Text>
      ) : null}
      {!loading && items.length === 0 ? (
        <Text style={shellStyles.mutedText}>Trash is empty.</Text>
      ) : null}
      {review ? (
        <View style={calendarStyles.requestCard}>
          <Text style={shellStyles.mutedText}>
            {review.item.title} ({scopeLabel(review.item.edit_scope)}) may
            overlap another plan. Restore only if you accept that risk.
          </Text>
          <ActionButton
            compact
            disabled={restoring !== null}
            label="Restore anyway"
            onPress={() =>
              void restore(review.item, {
                conflictToken: review.conflictToken,
                operationId: review.operationId,
              })
            }
            requiresManage
          />
          <ActionButton
            compact
            label="Cancel"
            onPress={cancelReview}
            variant="secondary"
          />
        </View>
      ) : null}
      {items.map((item) => (
        <View
          key={`${item.event_id}:${item.version}`}
          style={calendarStyles.requestCard}
        >
          <Text style={formStyles.rowTitle}>{item.title}</Text>
          <Text style={formStyles.rowMeta}>
            {item.occurrence_date} · {scopeLabel(item.edit_scope)}
          </Text>
          <Text style={formStyles.rowMeta}>
            Expires {new Date(item.recoverable_until).toLocaleString()}
          </Text>
          <ActionButton
            compact
            disabled={
              restoring !== null ||
              Date.parse(item.recoverable_until) <= Date.now()
            }
            label={`Restore ${item.title}`}
            onPress={() => void restore(item)}
            requiresManage
          />
        </View>
      ))}
      {cursor ? (
        <ActionButton
          disabled={loading}
          label="Load more"
          onPress={() => void load(cursor, true)}
          variant="secondary"
        />
      ) : null}
      <ActionButton label="Done" onPress={onClose} variant="secondary" />
    </SectionCard>
  );
}
