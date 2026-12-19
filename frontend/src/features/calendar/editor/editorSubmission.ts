import type { AvailabilityResponse } from "@family-manager/family-api";

import { calendarChildPersonalWrite } from "../lib/calendarPageHelpers";
import {
  availabilityInputForEvent,
  availabilityReviewKey,
} from "./editorAvailability";
import * as changes from "./editorChanges";
import {
  editorIdentity,
  eventWriteFromState,
  type EditorState,
} from "./editorState";
import type { CalendarEditorContext, CalendarEditorSubmit } from "./types";
import { validationErrors } from "./editorValidation";

type SubmissionPreparation = {
  submittedState: EditorState;
  submittedEvent: CalendarEditorSubmit["event"];
  submittedChanges: CalendarEditorSubmit["changes"];
  requestOnly: boolean;
  availabilitySignature: string;
  attemptKey: string;
};

type AcknowledgedReview = { key: string; token: string | null } | null;

export function editorSubmissionState(
  state: EditorState,
  liveState?: Pick<EditorState, "tags">,
): EditorState {
  return liveState ? { ...state, ...liveState } : state;
}

export function editorSubmissionErrors(
  state: EditorState,
  context: CalendarEditorContext,
  canManageSchool: boolean,
): Record<string, string> {
  const errors = validationErrors(state, canManageSchool);
  if (context.event?.recurrence && !state.editScope) {
    errors.editScope = "Choose which events to change.";
  }
  return errors;
}

export function prepareEditorSubmission({
  submittedState,
  context,
  canManageSchool,
  requestAction,
  selfId,
}: {
  submittedState: EditorState;
  context: CalendarEditorContext;
  canManageSchool: boolean;
  requestAction?: CalendarEditorSubmit["request_action"];
  selfId?: string;
}): SubmissionPreparation {
  const currentDraftEvent = eventWriteFromState(
    submittedState,
    context,
    canManageSchool,
  );
  const submittedEvent =
    requestAction === "save_personal"
      ? calendarChildPersonalWrite(currentDraftEvent, context.members)
      : currentDraftEvent;
  const submittedChanges =
    context.mode === "edit"
      ? changes.eventChangesFromWrite(submittedEvent, context)
      : undefined;
  const requestOnly =
    context.actor_kind === "child" &&
    (requestAction === "ask_to_share" || requestAction === "request_change");
  const availabilitySignature = JSON.stringify(
    availabilityInputForEvent(
      submittedState,
      context,
      submittedEvent,
      context.actor_kind === "child" ? selfId : undefined,
    ),
  );
  const attemptKey = JSON.stringify({
    editor: editorIdentity(context),
    selfId,
    requestAction: requestAction ?? null,
    event: submittedEvent,
    changes: submittedChanges,
    editScope: submittedState.editScope,
  });

  return {
    submittedState,
    submittedEvent,
    submittedChanges,
    requestOnly,
    availabilitySignature,
    attemptKey,
  };
}

export function reviewEditorSubmission(
  availabilitySignature: string,
  checked: AvailabilityResponse | null,
  acknowledgedReview: AcknowledgedReview,
): {
  acknowledgementRequired: boolean;
  reviewedToken?: string | null;
} {
  const checkedReview = checked
    ? availabilityReviewKey(availabilitySignature, checked)
    : null;
  return {
    acknowledgementRequired: Boolean(
      checked?.conflicts.length && acknowledgedReview?.key !== checkedReview,
    ),
    reviewedToken:
      checked?.conflicts.length && acknowledgedReview?.key === checkedReview
        ? acknowledgedReview.token
        : checked?.conflict_acknowledgement_token,
  };
}

export function editorSubmissionInput({
  preparation,
  context,
  reviewedToken,
  requestAction,
}: {
  preparation: SubmissionPreparation;
  context: CalendarEditorContext;
  reviewedToken?: string | null;
  requestAction?: CalendarEditorSubmit["request_action"];
}): CalendarEditorSubmit {
  const { submittedState, submittedEvent, submittedChanges } = preparation;
  return {
    event: submittedEvent,
    ...(submittedChanges ? { changes: submittedChanges } : {}),
    ...(context.event ? { expected_version: context.event.version } : {}),
    ...(context.event?.recurrence
      ? { edit_scope: submittedState.editScope || undefined }
      : {}),
    ...(context.occurrence
      ? {
          original_occurrence_key: context.occurrence.original_occurrence_key,
        }
      : {}),
    ...(reviewedToken
      ? {
          conflict_acknowledgement_token: reviewedToken,
        }
      : {}),
    ...(requestAction ? { request_action: requestAction } : {}),
  };
}
