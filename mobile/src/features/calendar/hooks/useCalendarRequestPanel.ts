import type {
  CalendarRequest,
  EventTime,
  EventWrite,
} from "@family-manager/family-api/models/calendar";
import { useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api/client";
import { formatError } from "../../../utils/format";
import {
  availabilityForRequest,
  conflictChallenge,
  eventWriteForRequest,
  type RequestConflictChallenge,
} from "../lib/calendarRequestActions";
import {
  emptyRequestDraft,
  requestDraftTime,
  type RequestDraft,
  validRequestDraft,
} from "../lib/calendarRequestPanel";
import { operationId } from "../lib/calendarPresentation";

type Decision = "approve" | "edit_and_approve" | "suggest_change" | "decline";

type DecisionReview = {
  request: CalendarRequest;
  decision: Decision;
  publishedEvent?: EventWrite;
  decisionNote?: string;
};

type ConflictReview = RequestConflictChallenge &
  DecisionReview & {
    decision: "approve" | "edit_and_approve";
  };

type Params = {
  requests: CalendarRequest[];
  canReview: boolean;
  canWrite: boolean;
  defaultMemberId?: string | null;
  timezone: string;
  onAccessRevoked: () => void;
  onReload: () => Promise<void>;
};

export function useCalendarRequestPanel({
  requests,
  canReview,
  canWrite,
  defaultMemberId,
  timezone,
  onAccessRevoked,
  onReload,
}: Params) {
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [idea, setIdea] = useState(emptyRequestDraft);
  const [revision, setRevision] = useState<{
    id: string;
    draft: RequestDraft;
  } | null>(null);
  const [reviewTitles, setReviewTitles] = useState<Record<string, string>>({});
  const [timeOverrides, setTimeOverrides] = useState<Record<string, EventTime>>(
    {},
  );
  const [conflict, setConflict] = useState<ConflictReview | null>(null);
  const operations = useRef(new Map<string, string>());

  useEffect(() => {
    if (!canReview && conflict) setConflict(null);
  }, [canReview, conflict]);
  useEffect(() => {
    if (!conflict) return;
    const refreshed = requests.find((item) => item.id === conflict.request.id);
    if (refreshed?.version !== conflict.request.version) setConflict(null);
  }, [conflict, requests]);

  function stableOperation(action: string, payload: unknown): [string, string] {
    const key = `${action}:${JSON.stringify(payload)}`;
    const existing = operations.current.get(key);
    if (existing) return [existing, key];
    const created = operationId(action);
    operations.current.set(key, created);
    return [created, key];
  }

  function handleFailure(caught: unknown, fallback: string) {
    if (caught instanceof ApiClientError && caught.status === 403) {
      onAccessRevoked();
      setActionError("Calendar access changed. The request was not updated.");
    } else if (
      caught instanceof ApiClientError &&
      caught.code === "stale_version"
    ) {
      setConflict(null);
      setActionError(
        "This request changed on the server. Your draft is still here; review the refreshed request and try again.",
      );
      void onReload();
    } else if (caught instanceof ApiClientError && caught.status === 422) {
      setActionError(`Check the request details: ${caught.detail}`);
    } else setActionError(`${fallback}: ${formatError(caught)}`);
  }

  async function sendDecision(review: DecisionReview, token?: string) {
    if (!canReview || busy) return;
    const payload = {
      expected_version: review.request.version,
      decision: review.decision,
      source_event_expected_version: review.request.source_event_version,
      published_event: review.publishedEvent,
      decision_note: review.decisionNote,
      conflict_acknowledgement_token: token,
    };
    const [operation_id, key] = stableOperation("request-decision", {
      requestId: review.request.id,
      ...payload,
    });
    setBusy(review.request.id);
    setActionError(null);
    setMessage(null);
    try {
      await apiClient.calendarRequestDecision(review.request.id, {
        operation_id,
        ...payload,
      });
      operations.current.delete(key);
      setConflict(null);
      setMessage(
        `${review.request.proposal.title} was ${review.decision.includes("approve") ? "approved" : "updated"}.`,
      );
      await onReload();
    } catch (caught) {
      const challenge = conflictChallenge(caught);
      if (
        challenge &&
        (review.decision === "approve" ||
          review.decision === "edit_and_approve")
      ) {
        setConflict({ ...review, ...challenge, decision: review.decision });
        setActionError(
          caught instanceof ApiClientError && caught.code === "conflict_changed"
            ? "The conflict changed. Review the current warning before approving."
            : "Review the current conflict before approving.",
        );
      } else handleFailure(caught, "Could not update request");
    } finally {
      setBusy(null);
    }
  }

  async function decide(request: CalendarRequest, decision: Decision) {
    if (!canReview || busy) return;
    const decisionNote = notes[request.id]?.trim() || undefined;
    if (decision === "suggest_change" || decision === "decline") {
      await sendDecision({ request, decision, decisionNote });
      return;
    }
    const editedTitle = reviewTitles[request.id]?.trim();
    const candidate = eventWriteForRequest(request, {
      ...(editedTitle ? { title: editedTitle } : {}),
      ...(timeOverrides[request.id] ? { time: timeOverrides[request.id] } : {}),
    });
    if (
      request.kind === "promote_event" &&
      request.recurrence_scope === "occurrence"
    ) {
      await sendDecision({
        request,
        decision,
        publishedEvent: decision === "edit_and_approve" ? candidate : undefined,
        decisionNote,
      });
      return;
    }
    setBusy(request.id);
    setActionError(null);
    setMessage(null);
    try {
      const preview = await apiClient.calendarAvailability(
        availabilityForRequest(request, candidate),
      );
      if (!preview.checked_horizon.complete) {
        setActionError(
          "Availability coverage is incomplete. Retry before deciding this request.",
        );
        return;
      }
      const publishedEvent =
        decision === "edit_and_approve" ? candidate : undefined;
      if (preview.conflicts.length > 0) {
        if (!preview.conflict_acknowledgement_token) {
          setActionError(
            "Conflicts were found but cannot be acknowledged safely. Retry the review.",
          );
          return;
        }
        setConflict({
          request,
          decision,
          publishedEvent,
          decisionNote,
          token: preview.conflict_acknowledgement_token,
          conflicts: preview.conflicts,
          alternatives: preview.alternatives,
        });
        return;
      }
      await sendDecision({ request, decision, publishedEvent, decisionNote });
    } catch (caught) {
      handleFailure(caught, "Could not check availability");
    } finally {
      setBusy(null);
    }
  }

  async function withdraw(request: CalendarRequest) {
    if (!canWrite || busy) return;
    const payload = { expected_version: request.version };
    const [operation_id, key] = stableOperation("request-withdraw", {
      requestId: request.id,
      ...payload,
    });
    setBusy(request.id);
    setActionError(null);
    try {
      await apiClient.calendarRequestWithdraw(request.id, {
        operation_id,
        ...payload,
      });
      operations.current.delete(key);
      await onReload();
    } catch (caught) {
      handleFailure(caught, "Could not withdraw request");
    } finally {
      setBusy(null);
    }
  }

  async function createIdea() {
    if (
      !canWrite ||
      canReview ||
      busy ||
      !defaultMemberId ||
      !validRequestDraft(idea)
    ) {
      if (!validRequestDraft(idea))
        setActionError(
          "Enter a title, valid date, and an end time after the start.",
        );
      return;
    }
    const payload = {
      kind: "new_event" as const,
      proposal: {
        title: idea.title.trim(),
        time: requestDraftTime(idea, timezone),
        requested_scope: idea.audience,
        suggested_member_ids: [
          ...new Set([defaultMemberId, ...idea.suggested]),
        ],
        needs_ride: idea.needsRide,
        private_fields_present: false,
      },
      requester_note: idea.note.trim() || undefined,
    };
    const [operation_id, key] = stableOperation("request-new", payload);
    setBusy("new");
    setActionError(null);
    try {
      await apiClient.calendarRequestCreate({ operation_id, ...payload });
      operations.current.delete(key);
      setIdea(emptyRequestDraft());
      await onReload();
    } catch (caught) {
      handleFailure(caught, "Could not send request");
    } finally {
      setBusy(null);
    }
  }

  async function revise(request: CalendarRequest, draft: RequestDraft) {
    if (!canWrite || busy || !validRequestDraft(draft)) return;
    const payload = {
      expected_version: request.version,
      proposal: {
        ...request.proposal,
        title: draft.title.trim(),
        time: requestDraftTime(draft, timezone),
        requested_scope: draft.audience,
        suggested_member_ids: [
          ...new Set([request.requester_member.id, ...draft.suggested]),
        ],
        needs_ride: draft.needsRide,
      },
      requester_note: draft.note.trim() || undefined,
    };
    const [operation_id, key] = stableOperation("request-revise", {
      requestId: request.id,
      ...payload,
    });
    setBusy(request.id);
    setActionError(null);
    try {
      await apiClient.calendarRequestUpdate(request.id, {
        operation_id,
        ...payload,
      });
      operations.current.delete(key);
      setRevision(null);
      await onReload();
    } catch (caught) {
      handleFailure(caught, "Could not revise request");
    } finally {
      setBusy(null);
    }
  }

  const currentConflict =
    conflict &&
    requests.some(
      (request) =>
        request.id === conflict.request.id &&
        request.version === conflict.request.version,
    )
      ? conflict
      : null;

  return {
    actionError,
    busy,
    conflict: currentConflict,
    createIdea,
    decide,
    idea,
    message,
    notes,
    reviewTitles,
    revision,
    revise,
    sendDecision,
    setActionError,
    setConflict,
    setIdea,
    setNotes,
    setReviewTitles,
    setRevision,
    setTimeOverrides,
    withdraw,
  };
}
