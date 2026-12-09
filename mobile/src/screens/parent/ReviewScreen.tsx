import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { apiClient } from "../../api/client";
import type { SubmissionReview, SubmissionReviewItem } from "../../api/models";
import { ActionButton } from "../../components/ActionButton";
import { InlineNotice } from "../../components/InlineNotice";
import { LoadingRow } from "../../components/LoadingRow";
import { ScreenHeader } from "../../components/ScreenHeader";
import { SectionCard } from "../../components/SectionCard";
import { useModuleAccess } from "../../modules/ModuleAccessContext";
import { cardStyles } from "../../styles/cards";
import { formStyles } from "../../styles/forms";
import { shellStyles } from "../../styles/shell";
import { formatError } from "../../utils/format";

export function ParentReviewScreen() {
  const actionLock = useRef(false);
  const refreshing = useRef(false);
  const requestId = useRef(0);
  const mounted = useRef(false);
  const { canManageRef } = useModuleAccess();
  const [submissions, setSubmissions] = useState<SubmissionReview[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const cursors = useRef<Array<string | undefined>>([undefined]);

  const refresh = useCallback(async (
    afterSave = false,
    cursor?: string,
    targetPage = 0,
  ) => {
    const request = ++requestId.current;
    refreshing.current = true;
    setLoading(true);
    setError(null);
    try {
      const page = await apiClient.listSubmissionsPage({
        status: "PENDING",
        limit: 20,
        cursor,
      });
      if (request !== requestId.current) return;
      setSubmissions(page.items);
      setNextCursor(page.next_cursor);
      setPageIndex(targetPage);
    } catch (refreshError) {
      if (request !== requestId.current) return;
      setError(`${afterSave ? "Decision saved, but refresh failed. Tap Refresh to update the queue. " : ""}${formatError(refreshError)}`);
    } finally {
      if (request === requestId.current) { refreshing.current = false; setLoading(false); }
    }
  }, []);

  function nextPage() {
    if (refreshing.current || actionLock.current || nextCursor === null) return;
    const targetPage = pageIndex + 1;
    cursors.current = [...cursors.current.slice(0, targetPage), nextCursor];
    void refresh(false, nextCursor, targetPage);
  }

  function previousPage() {
    if (refreshing.current || actionLock.current || pageIndex === 0) return;
    const targetPage = pageIndex - 1;
    void refresh(false, cursors.current[targetPage], targetPage);
  }

  async function refreshFirstPage(afterSave: boolean) {
    cursors.current = [undefined];
    await refresh(afterSave, undefined, 0);
  }

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const requests = requestId;
    return () => { mounted.current = false; requests.current += 1; };
  }, [refresh]);

  async function approveAll(submissionId: number) {
    if (!canManageRef.current || actionLock.current || refreshing.current) return;
    actionLock.current = true;
    setActionId(`submission-${submissionId}`);
    setError(null);
    setSuccess(null);
    try {
      await apiClient.approveSubmission(submissionId);
      if (!mounted.current) return;
      setSuccess("Submission approved.");
      setSubmissions((current) => current.filter((row) => row.id !== submissionId));
      await refreshFirstPage(true);
    } catch (approvalError) {
      setError(formatError(approvalError));
    } finally {
      actionLock.current = false;
      setActionId(null);
    }
  }

  async function decideItem(
    submissionId: number,
    item: SubmissionReviewItem,
    status: "APPROVED" | "REJECTED",
  ) {
    if (!canManageRef.current || actionLock.current || refreshing.current) return;
    actionLock.current = true;
    setActionId(`item-${item.id}-${status}`);
    setError(null);
    setSuccess(null);
    try {
      const updated = await apiClient.decideSubmissionItem(submissionId, item.id, { status });
      if (!mounted.current) return;
      setSubmissions((current) => current.map((row) => row.id === submissionId ? updated : row).filter((row) => row.status === "PENDING"));
      setSuccess(status === "APPROVED" ? "Chore approved." : "Chore rejected.");
      await refreshFirstPage(true);
    } catch (decisionError) {
      setError(formatError(decisionError));
    } finally {
      actionLock.current = false;
      setActionId(null);
    }
  }

  return (
    <View>
      <ScreenHeader
        subtitle="Pending child submissions"
        title="Review"
        trailing={
          <ActionButton
            compact
            disabled={loading || actionId !== null}
            label={loading ? "Refreshing" : "Refresh"}
            onPress={() => refresh(false, cursors.current[pageIndex], pageIndex)}
            variant="secondary"
          />
        }
      />
      {error !== null ? <InlineNotice tone="error" message={error} /> : null}
      {success !== null ? <InlineNotice tone="success" message={success} /> : null}
      {loading && submissions.length === 0 ? (
        <SectionCard title="Pending">
          <LoadingRow label="Loading submissions" />
        </SectionCard>
      ) : submissions.length === 0 && error === null ? (
        <SectionCard title="Pending">
          <Text style={shellStyles.mutedText}>{pageIndex === 0 ? "No pending submissions." : "No pending submissions on this page."}</Text>
        </SectionCard>
      ) : (
        submissions.map((submission) => (
          <SectionCard
            key={submission.id}
            subtitle={`${submission.child_name} · ${submission.for_date}`}
            title={`Submission #${submission.id}`}
          >
            {submission.items.map((item) => (
              <View key={item.id} style={cardStyles.reviewItem}>
                <View style={formStyles.rowMain}>
                  <Text style={formStyles.rowTitle}>{item.chore_name}</Text>
                  <Text style={formStyles.rowMeta}>{item.status}</Text>
                </View>
                <View style={cardStyles.itemButtonRow}>
                  <ActionButton
                    compact
                    disabled={actionId !== null || loading || item.status !== "PENDING"}
                    label="Approve"
                    requiresManage
                    onPress={() => decideItem(submission.id, item, "APPROVED")}
                    variant="secondary"
                  />
                  <ActionButton
                    compact
                    disabled={actionId !== null || loading || item.status !== "PENDING"}
                    label="Reject"
                    requiresManage
                    onPress={() => decideItem(submission.id, item, "REJECTED")}
                    variant="danger"
                  />
                </View>
              </View>
            ))}
            <ActionButton
              disabled={actionId !== null || loading}
              label={
                actionId === `submission-${submission.id}`
                  ? "Approving..."
                  : "Approve all"
              }
              onPress={() => approveAll(submission.id)}
              requiresManage
            />
          </SectionCard>
        ))
      )}
      {submissions.length > 0 || pageIndex > 0 ? (
        <View style={formStyles.inlineButtons}>
          <ActionButton
            compact
            disabled={loading || actionId !== null || pageIndex === 0}
            label="Previous page"
            onPress={previousPage}
            variant="secondary"
          />
          <ActionButton
            compact
            disabled={loading || actionId !== null || nextCursor === null}
            label="Next page"
            onPress={nextPage}
            variant="secondary"
          />
        </View>
      ) : null}
    </View>
  );
}
