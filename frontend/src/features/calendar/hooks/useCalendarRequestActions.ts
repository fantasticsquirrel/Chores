import type { CalendarRequest, EventWrite } from "@family-manager/family-api";
import { useRef, type Dispatch, type SetStateAction } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { calendarOperationId } from "../lib/calendarPageHelpers";
import {
  availabilityForCalendarRequest,
  conflictChallengeFromError,
  eventWriteForCalendarRequest,
  type CalendarConflictReview,
  type CalendarRequestDecision,
} from "../lib/calendarRequestApproval";

export type RequestActionContext = {
  canParentManage: boolean;
  canWrite: boolean;
  loadRange: () => Promise<unknown>;
  loadSidebar: () => Promise<unknown>;
  refreshModuleAccess: () => Promise<void>;
  setActionError: Dispatch<SetStateAction<string | null>>;
  setActionMessage: Dispatch<SetStateAction<string | null>>;
  setBusyRequestId: Dispatch<SetStateAction<string | null>>;
  setRequestConflict: Dispatch<SetStateAction<CalendarConflictReview | null>>;
  setSelectedRequest: Dispatch<SetStateAction<CalendarRequest | null>>;
};

export function useCalendarRequestActions(c: RequestActionContext) {
  const operationIds = useRef(new Map<string, string>());

  function operationId(prefix: string, payload: unknown): [string, string] {
    const key = `${prefix}:${JSON.stringify(payload)}`;
    const existing = operationIds.current.get(key);
    if (existing) return [existing, key];
    const created = calendarOperationId(prefix);
    operationIds.current.set(key, created);
    return [created, key];
  }

  async function decideRequest(
    request: CalendarRequest,
    decision: CalendarRequestDecision,
    publishedEvent?: EventWrite,
    decisionNote?: string,
    conflictAcknowledgementToken?: string,
  ): Promise<void> {
    if (!c.canParentManage) {
      c.setActionError(
        "Only a parent with Calendar management access can decide requests.",
      );
      return;
    }
    c.setBusyRequestId(request.id);
    c.setActionError(null);
    try {
      const approval = ["approve", "edit_and_approve"].includes(decision);
      const candidate = publishedEvent ?? eventWriteForCalendarRequest(request);
      const authoritativeOccurrencePromotion =
        request.kind === "promote_event" &&
        request.recurrence_scope === "occurrence";
      if (
        approval &&
        !conflictAcknowledgementToken &&
        !authoritativeOccurrencePromotion
      ) {
        const preview = await apiClient.calendarAvailability(
          availabilityForCalendarRequest(request, candidate),
        );
        if (!preview.checked_horizon.complete) {
          c.setActionError(
            "Availability coverage is incomplete. Retry before deciding this request.",
          );
          return;
        }
        if (preview.conflicts.length > 0) {
          if (!preview.conflict_acknowledgement_token) {
            c.setActionError(
              "Conflicts were found, but they could not be acknowledged safely. Retry the review.",
            );
            return;
          }
          c.setSelectedRequest(request);
          c.setRequestConflict({
            requestId: request.id,
            requestVersion: request.version,
            decision: decision as "approve" | "edit_and_approve",
            ...(publishedEvent ? { publishedEvent } : {}),
            ...(decisionNote ? { decisionNote } : {}),
            token: preview.conflict_acknowledgement_token,
            conflicts: preview.conflicts,
            alternatives: preview.alternatives,
          });
          return;
        }
      }
      const payload = {
        expected_version: request.version,
        decision,
        source_event_expected_version: request.source_event_version,
        published_event: publishedEvent,
        decision_note: decisionNote,
        conflict_acknowledgement_token: conflictAcknowledgementToken,
      };
      const [operation_id, key] = operationId("decision", {
        requestId: request.id,
        ...payload,
      });
      await apiClient.calendarRequestDecision(request.id, {
        operation_id,
        ...payload,
      });
      operationIds.current.delete(key);
      c.setSelectedRequest(null);
      c.setRequestConflict(null);
      await Promise.all([c.loadSidebar(), c.loadRange()]);
      c.setActionMessage(
        `${request.proposal.title} was ${decision === "suggest_change" ? "returned with a change request" : decision === "decline" ? "declined" : "approved"}.`,
      );
    } catch (error: unknown) {
      const challenge = conflictChallengeFromError(error);
      if (challenge) {
        c.setSelectedRequest(request);
        c.setRequestConflict({
          requestId: request.id,
          requestVersion: request.version,
          decision: decision as "approve" | "edit_and_approve",
          ...(publishedEvent ? { publishedEvent } : {}),
          ...(decisionNote ? { decisionNote } : {}),
          ...challenge,
        });
        c.setActionError(
          error instanceof ApiClientError && error.code === "conflict_changed"
            ? "The conflict check changed. Review the current warning before approving."
            : "Review the current conflict before approving.",
        );
      } else if (error instanceof ApiClientError && error.status === 403) {
        await c.refreshModuleAccess();
        c.setActionError(
          "Calendar access changed. The request was not updated.",
        );
      } else if (
        error instanceof ApiClientError &&
        error.code === "stale_version"
      ) {
        const current = await apiClient.calendarRequest(request.id);
        c.setSelectedRequest(current.request);
        c.setRequestConflict(null);
        c.setActionError(
          "This request changed on the server. Your draft is still open; review the refreshed version and try again.",
        );
        await c.loadSidebar();
      } else {
        const prefix =
          error instanceof ApiClientError && error.status === 422
            ? "Check the request details"
            : "Could not update request";
        c.setActionError(`${prefix}: ${formatApiError(error)}`);
      }
    } finally {
      c.setBusyRequestId(null);
    }
  }

  async function reviseRequest(
    request: CalendarRequest,
    proposal: CalendarRequest["proposal"],
    requesterNote?: string,
  ): Promise<void> {
    if (!c.canWrite) {
      c.setActionError(
        "Calendar management access is required to revise this request.",
      );
      return;
    }
    c.setBusyRequestId(request.id);
    c.setActionError(null);
    try {
      const payload = {
        expected_version: request.version,
        proposal,
        requester_note: requesterNote,
      };
      const [operation_id, key] = operationId("revise", {
        requestId: request.id,
        ...payload,
      });
      await apiClient.calendarRequestUpdate(request.id, {
        operation_id,
        ...payload,
      });
      operationIds.current.delete(key);
      c.setSelectedRequest(null);
      c.setRequestConflict(null);
      await c.loadSidebar();
      c.setActionMessage("Request revised and sent back for review.");
    } catch (error: unknown) {
      c.setActionError(`Could not revise request: ${formatApiError(error)}`);
    } finally {
      c.setBusyRequestId(null);
    }
  }

  async function withdrawRequest(request: CalendarRequest): Promise<void> {
    if (!c.canWrite) {
      c.setActionError(
        "Calendar management access is required to withdraw this request.",
      );
      return;
    }
    c.setBusyRequestId(request.id);
    try {
      const payload = { expected_version: request.version };
      const [operation_id, key] = operationId("withdraw", {
        requestId: request.id,
        ...payload,
      });
      await apiClient.calendarRequestWithdraw(request.id, {
        operation_id,
        ...payload,
      });
      operationIds.current.delete(key);
      c.setSelectedRequest(null);
      c.setRequestConflict(null);
      await c.loadSidebar();
      c.setActionMessage(
        "Request withdrawn. Any personal plan remains private.",
      );
    } catch (error: unknown) {
      c.setActionError(`Could not withdraw request: ${formatApiError(error)}`);
    } finally {
      c.setBusyRequestId(null);
    }
  }

  return { decideRequest, reviseRequest, withdrawRequest };
}
