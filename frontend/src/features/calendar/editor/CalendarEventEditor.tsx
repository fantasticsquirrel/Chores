import type {
  AvailabilityInput,
  AvailabilityResponse,
  CalendarTemplate,
  RecurrenceRule,
} from "@family-manager/family-api";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";

import { EditorForm } from "./EditorForm";
import * as changes from "./editorChanges";
import {
  availabilityInputForEvent,
  availabilityReviewKey,
} from "./editorAvailability";
import {
  createInitialState,
  editorIdentity,
  eventTimeFromState,
  eventWriteFromState,
  type EditorState,
} from "./editorState";
import { applyTemplateToState } from "./personalTemplates";
import {
  applyEditorAlternative,
  editorErrorMessage,
  editorTitle,
} from "./editorPresentation";
import type {
  CalendarEditorSubmit,
  CalendarEventEditorProps,
  RecurrencePreview,
} from "./types";
import {
  editorSubmissionErrors,
  editorSubmissionInput,
  editorSubmissionState,
  prepareEditorSubmission,
  reviewEditorSubmission,
} from "./editorSubmission";
import { useEditorCatalogs } from "./useEditorCatalogs";
import { useEditorKeyboard } from "./useEditorKeyboard";
import { useEditorRecurrenceImpact } from "./useEditorRecurrenceImpact";
import { useEditorSubmissionAttempt } from "./useEditorSubmissionAttempt";
import "./calendar-editor.css";

function EditorSession(props: CalendarEventEditorProps): ReactElement {
  const { context, onCheckAvailability, onPreviewRecurrence } = props;
  const onDismiss = props.onDismiss;
  const [state, setState] = useState(() => createInitialState(context));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityResponse | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RecurrencePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [acknowledgedReview, setAcknowledgedReview] = useState<{
    key: string;
    token: string | null;
  } | null>(null);
  const catalogs = useEditorCatalogs(context);
  const submissionAttempt = useEditorSubmissionAttempt();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const availabilitySequence = useRef(0);
  const previewSequence = useRef(0);
  const activityLocked = props.busy || submitting || deleting;
  const writeLocked = activityLocked || props.write_locked === true;
  const onKeyDown = useEditorKeyboard(
    dialogRef,
    activityLocked,
    props.onDismiss,
  );

  const draftEvent = eventWriteFromState(
    state,
    context,
    catalogs.canManageSchool,
  );
  const privateFieldsAvailable = changes.privateEventFieldsAvailable(context);
  const canManageDisplay = changes.canManageEventDisplay(context);
  const editChanges =
    context.mode === "edit"
      ? changes.eventChangesFromWrite(draftEvent, context)
      : undefined;
  const recurrenceImpact = useEditorRecurrenceImpact({
    context,
    changes: editChanges,
    editScope: state.editScope,
    locked: writeLocked,
    preview: props.onPreviewRecurrenceImpact,
  });
  const selfId = context.members.find((member) => member.is_self)?.id;
  const availabilitySignature = JSON.stringify(
    availabilityInputForEvent(
      state,
      context,
      draftEvent,
      context.actor_kind === "child" ? selfId : undefined,
    ),
  );
  const currentReview = availability
    ? availabilityReviewKey(availabilitySignature, availability)
    : null;
  const recurrenceSignature = state.recurrenceEnabled
    ? JSON.stringify({
        time: eventTimeFromState(state),
        recurrence: state.recurrence,
        timezone: state.timezone,
        count: 5,
      })
    : "";

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    if (props.server_error) alertRef.current?.focus();
  }, [props.server_error]);

  useEffect(() => {
    if (catalogs.accessInvalidated) onDismiss();
  }, [catalogs.accessInvalidated, onDismiss]);

  useEffect(() => {
    if (props.write_locked || !context.can_manage) {
      availabilitySequence.current += 1;
      setAvailability(null);
      setChecking(false);
      return;
    }
    if (context.actor_kind === "child") return;
    setAvailability(null);
    setAcknowledgedReview(null);
    const sequence = ++availabilitySequence.current;
    const timer = window.setTimeout(() => {
      setChecking(true);
      setCheckError(null);
      void onCheckAvailability(
        JSON.parse(availabilitySignature) as AvailabilityInput,
      )
        .then((response) => {
          if (availabilitySequence.current === sequence)
            setAvailability(response);
        })
        .catch((error: unknown) => {
          if (availabilitySequence.current === sequence) {
            setAvailability(null);
            setCheckError(editorErrorMessage(error));
          }
        })
        .finally(() => {
          if (availabilitySequence.current === sequence) setChecking(false);
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    availabilitySignature,
    context.actor_kind,
    context.can_manage,
    onCheckAvailability,
    props.write_locked,
  ]);

  useEffect(() => {
    if (props.write_locked || !context.can_manage || !recurrenceSignature) {
      previewSequence.current += 1;
      setPreview(null);
      setPreviewError(null);
      setPreviewing(false);
      return;
    }
    const sequence = ++previewSequence.current;
    const timer = window.setTimeout(() => {
      setPreviewing(true);
      setPreviewError(null);
      void onPreviewRecurrence(
        JSON.parse(recurrenceSignature) as {
          time: ReturnType<typeof eventTimeFromState>;
          recurrence: RecurrenceRule;
          timezone: string;
          count: number;
        },
      )
        .then((response) => {
          if (previewSequence.current === sequence) setPreview(response);
        })
        .catch((error: unknown) => {
          if (previewSequence.current === sequence) {
            setPreview(null);
            setPreviewError(editorErrorMessage(error));
          }
        })
        .finally(() => {
          if (previewSequence.current === sequence) setPreviewing(false);
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    context.can_manage,
    onPreviewRecurrence,
    props.write_locked,
    recurrenceSignature,
  ]);

  function patch(changes: Partial<EditorState>): void {
    if (writeLocked) return;
    setState((current) => ({ ...current, ...changes }));
    setErrors({});
    setLocalError(null);
    setAvailability(null);
    setCheckError(null);
    setAcknowledgedReview(null);
    submissionAttempt.clear();
  }

  function applyTemplate(template: CalendarTemplate): void {
    if (writeLocked) return;
    setState((current) => applyTemplateToState(current, template));
    setErrors({});
    setLocalError(null);
    setAvailability(null);
    setCheckError(null);
    setAcknowledgedReview(null);
    setPreview(null);
    setPreviewError(null);
    submissionAttempt.clear();
  }

  async function checkNow(
    inputSignature = availabilitySignature,
  ): Promise<AvailabilityResponse | null> {
    if (writeLocked) return null;
    const sequence = ++availabilitySequence.current;
    setChecking(true);
    setCheckError(null);
    try {
      const response = await onCheckAvailability(
        JSON.parse(inputSignature) as AvailabilityInput,
      );
      if (availabilitySequence.current === sequence) setAvailability(response);
      return response;
    } catch (error: unknown) {
      if (availabilitySequence.current === sequence) {
        setAvailability(null);
        setCheckError(editorErrorMessage(error));
      }
      return null;
    } finally {
      if (availabilitySequence.current === sequence) setChecking(false);
    }
  }

  async function submit(
    requestAction?: CalendarEditorSubmit["request_action"],
    liveState?: Pick<EditorState, "tags">,
  ): Promise<void> {
    if (writeLocked || !context.can_manage) return;
    const submittedState = editorSubmissionState(state, liveState);
    const nextErrors = editorSubmissionErrors(
      submittedState,
      context,
      catalogs.canManageSchool,
    );
    setErrors(nextErrors);
    setLocalError(null);
    if (Object.keys(nextErrors).length) {
      window.setTimeout(() =>
        dialogRef.current
          ?.querySelector<HTMLElement>("[aria-invalid='true']")
          ?.focus(),
      );
      return;
    }
    setSubmitting(true);
    try {
      const preparation = prepareEditorSubmission({
        submittedState,
        context,
        canManageSchool: catalogs.canManageSchool,
        requestAction,
        selfId,
      });
      const {
        submittedEvent,
        submittedChanges,
        requestOnly,
        availabilitySignature: saveAvailabilitySignature,
        attemptKey,
      } = preparation;
      const replay = submissionAttempt.matching(attemptKey);
      if (replay) {
        await catalogs.verifyWrite(replay.changes ?? replay.event);
        await props.onSubmit(replay);
        submissionAttempt.clear();
        props.onDismiss();
        return;
      }
      const checked = requestOnly
        ? null
        : await checkNow(saveAvailabilitySignature);
      if (!requestOnly && !checked) {
        setLocalError(
          "Availability could not be verified. Review the error and try again.",
        );
        return;
      }
      if (checked && !checked.checked_horizon.complete) {
        setLocalError(
          "Availability coverage is incomplete. Choose a verified time or try again.",
        );
        return;
      }
      const submissionReview = reviewEditorSubmission(
        saveAvailabilitySignature,
        checked,
        acknowledgedReview,
      );
      if (submissionReview.acknowledgementRequired) {
        setAcknowledgedReview(null);
        setLocalError(
          "Review and acknowledge the current conflicts before saving.",
        );
        return;
      }
      await catalogs.verifyWrite(submittedChanges ?? submittedEvent);
      const input = editorSubmissionInput({
        preparation,
        context,
        reviewedToken: submissionReview.reviewedToken,
        requestAction,
      });
      submissionAttempt.remember(attemptKey, input);
      await props.onSubmit(input);
      submissionAttempt.clear();
      props.onDismiss();
    } catch (error: unknown) {
      if (submissionAttempt.rejected(error)) {
        setAcknowledgedReview(null);
        setAvailability(null);
      }
      setLocalError(editorErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function deleteEvent(): Promise<void> {
    if (!props.onDelete || !context.event || !state.editScope || writeLocked)
      return;
    setDeleting(true);
    setLocalError(null);
    try {
      await props.onDelete({
        expected_version: context.event.version,
        edit_scope: state.editScope,
        ...(context.occurrence
          ? {
              original_occurrence_key:
                context.occurrence.original_occurrence_key,
            }
          : {}),
      });
      props.onDismiss();
    } catch (error: unknown) {
      setLocalError(editorErrorMessage(error));
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return createPortal(
    <div className="calendar-editor" role="presentation">
      <div
        ref={dialogRef}
        className="calendar-editor__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="calendar-editor-title"
        aria-describedby="calendar-editor-context"
        onKeyDown={onKeyDown}
      >
        <header className="calendar-editor__header">
          <div>
            <p className="calendar-editor__eyebrow">Calendar event</p>
            <h2 id="calendar-editor-title">{editorTitle(context)}</h2>
            <p id="calendar-editor-context">
              Plan the time, people, and visibility.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="calendar-editor__close"
            aria-label="Close editor"
            disabled={activityLocked}
            onClick={props.onDismiss}
          >
            ×
          </button>
        </header>
        <EditorForm
          editor={{
            ...props,
            private_fields_available: privateFieldsAvailable,
            can_manage_display: canManageDisplay,
          }}
          state={state}
          catalogs={catalogs}
          errors={errors}
          activityLocked={activityLocked}
          writeLocked={writeLocked}
          availability={availability}
          checking={checking}
          checkError={checkError}
          conflictsAcknowledged={
            acknowledgedReview !== null &&
            acknowledgedReview.key === currentReview
          }
          preview={preview}
          previewing={previewing}
          previewError={previewError}
          recurrenceImpact={recurrenceImpact}
          localError={localError}
          alertRef={alertRef}
          confirmDelete={confirmDelete}
          onPatch={patch}
          onApplyTemplate={applyTemplate}
          onSubmit={(action, liveState) => void submit(action, liveState)}
          onDelete={() => void deleteEvent()}
          onSetConfirmDelete={setConfirmDelete}
          onCheck={() => void checkNow()}
          onAcknowledgeConflicts={(acknowledged) => {
            if (!acknowledged || !currentReview) setAcknowledgedReview(null);
            else
              setAcknowledgedReview({
                key: currentReview,
                token: availability?.conflict_acknowledgement_token ?? null,
              });
          }}
          onApplyAlternative={(start, end, timezone) =>
            patch(applyEditorAlternative(state, start, end, timezone))
          }
        />
      </div>
    </div>,
    document.body,
  );
}

export function CalendarEventEditor(
  props: CalendarEventEditorProps,
): ReactElement | null {
  if (!props.open) return null;
  return <EditorSession key={editorIdentity(props.context)} {...props} />;
}

export type { CalendarEventEditorProps } from "./types";
