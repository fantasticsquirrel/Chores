import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CalendarAvailabilityResponse,
  CalendarEvent,
  CalendarRecurrenceImpactResponse,
  CalendarRecurrencePreviewResponse,
} from "@family-manager/family-api/models";
import { apiClient } from "../../../api/client";
import { formatError } from "../../../utils/format";
import type { CalendarEventEditorProps } from "./CalendarEventEditor";
import {
  draftFromEvent,
  eventWriteFromDraft,
  newOperationId,
  stableDraftKey,
  validateDraft,
  type CalendarEditorDraft,
} from "./editorState";
import { eventChangesFromDraft } from "./editorChanges";
import { calendarEditorModeKey } from "./editorSessionIdentity";
import {
  availabilityRequestForEvent,
  availabilityReviewKey,
  availabilitySaveReviewError,
} from "./editorAvailability";
import { applyTemplateToDraft } from "./personalTemplates";
import { submitCalendarRequest } from "./submitCalendarRequest";
import { useEditorCatalogs } from "./useEditorCatalogs";
import { useCalendarEventActions } from "./useCalendarEventActions";
import { calendarDomainError, fieldKey, initialDraft } from "./editorSupport";
import { calendarEditorPreviewActions } from "./calendarEditorPreviewActions";
import {
  isAuthoritativeCalendarFailure,
  type CalendarSaveAttempt,
} from "./calendarSaveAttempt";

type Operation = { action: string; key: string; id: string };

export function useCalendarEditor(props: CalendarEventEditorProps) {
  const { canManage, members, mode, onSaved, timezone } = props;
  const writeLocked = props.writeLocked === true;
  const modeKey = calendarEditorModeKey(mode);
  const catalogs = useEditorCatalogs({ canManage, modeKey, writeLocked });
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [draft, setDraftState] = useState<CalendarEditorDraft>(() =>
    initialDraft(mode, timezone, members),
  );
  const [baseline, setBaseline] = useState(() =>
    stableDraftKey(initialDraft(mode, timezone, members)),
  );
  const [loading, setLoading] = useState(mode.kind === "edit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [stale, setStale] = useState(false);
  const [availability, setAvailability] =
    useState<CalendarAvailabilityResponse | null>(null);
  const [availabilityInput, setAvailabilityInput] = useState<string | null>(
    null,
  );
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [overlapAcknowledged, setOverlapAcknowledged] = useState(false);
  const [recurrencePreview, setRecurrencePreview] =
    useState<CalendarRecurrencePreviewResponse | null>(null);
  const [recurrenceImpact, setRecurrenceImpact] =
    useState<CalendarRecurrenceImpactResponse | null>(null);
  const alive = useRef(true);
  const generation = useRef(0);
  const availabilityEpoch = useRef(0);
  const authorityEpoch = useRef(0);
  const operation = useRef<Operation | null>(null);
  const saveAttempt = useRef<CalendarSaveAttempt | null>(null);
  const acknowledgedReview = useRef<{
    key: string;
    token: string | null;
  } | null>(null);

  const load = useCallback(async () => {
    const request = ++generation.current;
    availabilityEpoch.current += 1;
    setLoading(mode.kind === "edit");
    setError(null);
    setStale(false);
    if (mode.kind === "create") {
      setLoading(false);
      return;
    }
    let loadedEvent: CalendarEvent | null = null;
    try {
      loadedEvent = (
        await apiClient.calendarEvent(mode.eventId, mode.originalOccurrenceKey)
      ).event;
    } catch (caught) {
      if (!alive.current || request !== generation.current) return;
      if (isAuthoritativeCalendarFailure(caught)) setEvent(null);
      setError(formatError(caught));
      setLoading(false);
      return;
    }
    if (!alive.current || request !== generation.current) return;
    const next = loadedEvent
      ? draftFromEvent(
          loadedEvent,
          mode.kind === "edit" ? mode.originalOccurrenceKey : undefined,
        )
      : draft;
    setEvent(loadedEvent);
    setDraftState(next);
    setBaseline(stableDraftKey(next));
    setAvailability(null);
    setAvailabilityInput(null);
    setRecurrenceImpact(null);
    setRecurrencePreview(null);
    setFieldErrors({});
    operation.current = null;
    saveAttempt.current = null;
    acknowledgedReview.current = null;
    setLoading(false);
    // The mode key is the reload boundary; draft edits must not refetch the event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeKey]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      generation.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!writeLocked) return;
    authorityEpoch.current += 1;
    availabilityEpoch.current += 1;
    setAvailability(null);
    setAvailabilityInput(null);
    setAvailabilityLoading(false);
    setOverlapAcknowledged(false);
    setRecurrenceImpact(null);
    setRecurrencePreview(null);
    setBusy(false);
  }, [writeLocked]);

  const setDraft = useCallback(
    (
      update:
        | Partial<CalendarEditorDraft>
        | ((old: CalendarEditorDraft) => CalendarEditorDraft),
    ) => {
      if (writeLocked) return;
      availabilityEpoch.current += 1;
      setDraftState((old) =>
        typeof update === "function" ? update(old) : { ...old, ...update },
      );
      setError(null);
      setFieldErrors({});
      setAvailability(null);
      setAvailabilityInput(null);
      setAvailabilityLoading(false);
      setOverlapAcknowledged(false);
      acknowledgedReview.current = null;
      setRecurrenceImpact(null);
      operation.current = null;
      saveAttempt.current = null;
    },
    [writeLocked],
  );

  const applyTemplate = useCallback(
    (template: Parameters<typeof applyTemplateToDraft>[1]) => {
      setDraft((current) => applyTemplateToDraft(current, template));
    },
    [setDraft],
  );

  const currentKey = stableDraftKey(draft);
  const dirty = currentKey !== baseline;
  const canEdit =
    mode.kind === "create"
      ? canManage
      : canManage && event?.allowed_actions.includes("update") === true;
  const self = members.find((member) => member.is_self);
  const isChild = self?.kind === "child";
  const hasBlockingConflict =
    availability?.conflicts.some(
      (conflict) => conflict.severity === "blocking",
    ) === true;

  function operationId(action: string, key = currentKey): string {
    if (operation.current?.action === action && operation.current.key === key)
      return operation.current.id;
    const next = { action, key, id: newOperationId() };
    operation.current = next;
    return next.id;
  }

  function handleError(caught: unknown) {
    if (!alive.current) return;
    const domain = calendarDomainError(caught);
    if (domain?.field_errors)
      setFieldErrors(
        Object.fromEntries(
          domain.field_errors.map((item) => [
            fieldKey(item.field),
            item.message,
          ]),
        ),
      );
    if (domain?.code === "stale_version") setStale(true);
    if (
      domain?.code === "conflict_changed" ||
      domain?.code === "conflict_ack_required"
    ) {
      setOverlapAcknowledged(false);
      acknowledgedReview.current = null;
      if (domain.conflict_token && availability)
        setAvailability({
          ...availability,
          conflict_acknowledgement_token: domain.conflict_token,
        });
    }
    if (domain?.code === "operation_reused") operation.current = null;
    setError(domain?.message ?? formatError(caught));
  }

  function acknowledgeOverlap(value: boolean) {
    setOverlapAcknowledged(value);
    const key = availabilityReviewKey(availabilityInput, availability);
    acknowledgedReview.current =
      value && key
        ? {
            key,
            token: availability?.conflict_acknowledgement_token ?? null,
          }
        : null;
  }

  async function save(personal = false) {
    if (!canEdit || writeLocked || busy || stale) return;
    const saveDraft =
      personal && self
        ? {
            ...draft,
            scope: "personal" as const,
            viewerMemberIds: [self.id],
            participants: [{ memberId: self.id, role: "required" as const }],
            transportLegs: [],
            resourceReservations: [],
            screenPublication: { mode: "hidden" as const, safeLabel: "" },
            schoolEnabled: false,
          }
        : draft;
    const validation = validateDraft(saveDraft);
    if (!validation.valid) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.message ?? "Check the event details.");
      return;
    }
    if (
      event?.recurrence &&
      draft.editScope !== "occurrence" &&
      !recurrenceImpact
    ) {
      setError(
        "Review the affected dates, exceptions and reminders before changing this series.",
      );
      return;
    }
    if (recurrenceImpact?.unresolved_exception_keys.length) {
      setError(
        "Resolve the listed recurrence exceptions before saving this series change.",
      );
      return;
    }
    const attemptKey = JSON.stringify({
      actor: self?.id ?? null,
      draft: stableDraftKey(saveDraft),
      eventVersion: event?.version ?? null,
      mode: modeKey,
      personal,
    });
    const epoch = authorityEpoch.current;
    setBusy(true);
    setError(null);
    try {
      let attempt =
        saveAttempt.current?.key === attemptKey ? saveAttempt.current : null;
      if (!attempt) {
        const authorizedDraft = await catalogs.prepareDraftForSave(saveDraft);
        if (!alive.current || authorityEpoch.current !== epoch || writeLocked)
          return;
        const eventWrite = eventWriteFromDraft(authorizedDraft);
        const availabilityRequest = availabilityRequestForEvent(
          authorizedDraft,
          eventWrite,
          event
            ? {
                event_id: event.id,
                ...(event.recurrence &&
                mode.kind === "edit" &&
                mode.originalOccurrenceKey
                  ? { original_occurrence_key: mode.originalOccurrenceKey }
                  : {}),
                expected_version: event.version,
              }
            : undefined,
          personal ? self?.id : undefined,
        );
        const availabilitySignature = JSON.stringify(availabilityRequest);
        const preview =
          await apiClient.calendarAvailability(availabilityRequest);
        if (!alive.current || authorityEpoch.current !== epoch || writeLocked)
          return;
        setAvailability(preview);
        setAvailabilityInput(availabilitySignature);
        const reviewError = availabilitySaveReviewError(
          availabilitySignature,
          preview,
          overlapAcknowledged
            ? (acknowledgedReview.current?.key ?? null)
            : null,
        );
        if (reviewError) {
          setOverlapAcknowledged(false);
          acknowledgedReview.current = null;
          setError(reviewError);
          return;
        }
        const token = preview.conflicts.length
          ? acknowledgedReview.current?.token
          : preview.conflict_acknowledgement_token;
        attempt =
          mode.kind === "create"
            ? {
                key: attemptKey,
                kind: "create" as const,
                request: {
                  operation_id: operationId(
                    "create",
                    stableDraftKey(saveDraft),
                  ),
                  event: eventWrite,
                  ...(token ? { conflict_acknowledgement_token: token } : {}),
                },
              }
            : {
                key: attemptKey,
                kind: "update" as const,
                eventId: mode.eventId,
                request: {
                  operation_id: operationId("update"),
                  expected_version: event!.version,
                  edit_scope: event!.recurrence ? draft.editScope : "series",
                  ...(event!.recurrence && mode.originalOccurrenceKey
                    ? { original_occurrence_key: mode.originalOccurrenceKey }
                    : {}),
                  changes: eventChangesFromDraft(
                    authorizedDraft,
                    event!,
                    self?.id,
                    saveDraft,
                  ),
                  ...(token ? { conflict_acknowledgement_token: token } : {}),
                },
              };
        saveAttempt.current = attempt;
      }
      const result =
        attempt.kind === "create"
          ? await apiClient.calendarCreate(attempt.request)
          : await apiClient.calendarUpdate(attempt.eventId, attempt.request);
      if (!alive.current || authorityEpoch.current !== epoch || writeLocked)
        return;
      const saved = result.result.event;
      setEvent(saved);
      const next = draftFromEvent(
        saved,
        result.result.occurrence?.original_occurrence_key,
      );
      setDraftState(next);
      setBaseline(stableDraftKey(next));
      operation.current = null;
      saveAttempt.current = null;
      acknowledgedReview.current = null;
      onSaved({
        eventId: saved.id,
        originalOccurrenceKey:
          result.result.occurrence?.original_occurrence_key,
        affectedDates: result.affected_dates,
      });
    } catch (caught) {
      if (isAuthoritativeCalendarFailure(caught)) {
        saveAttempt.current = null;
        operation.current = null;
        acknowledgedReview.current = null;
      }
      handleError(caught);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  function submitRequest(kind: "new_event" | "promote_event" | "change_event") {
    if (writeLocked) return Promise.resolve();
    return submitCalendarRequest({
      busy,
      currentKey,
      draft,
      event,
      handleError,
      isAlive: () => alive.current,
      kind,
      mode,
      onClose: props.onClose,
      operationId,
      resetOperation: () => {
        operation.current = null;
      },
      self,
      setBaseline,
      setBusy,
      setError,
      setFieldErrors,
    });
  }
  const { checkAvailability, previewImpact, previewRecurrence } =
    calendarEditorPreviewActions({
      alive,
      availabilityEpoch,
      authorityEpoch,
      draft,
      event,
      handleError,
      isChild: Boolean(isChild),
      mode,
      self,
      writeLocked,
      setAvailability,
      setAvailabilityInput,
      setAvailabilityLoading,
      setBusy,
      setError,
      setFieldErrors,
      setOverlapAcknowledged: acknowledgeOverlap,
      setRecurrenceImpact,
      setRecurrencePreview,
    });

  const mutation = useCalendarEventActions({
    alive,
    busy,
    draft,
    event,
    mode,
    writeLocked,
    onSaved,
    handleError,
    operationId,
    setBusy,
    setError,
    setEvent,
  });

  return {
    availability,
    availabilityLoading,
    busy,
    canEdit,
    dirty,
    draft,
    error,
    event,
    fieldErrors,
    hasBlockingConflict,
    isChild,
    loading,
    mutation,
    overlapAcknowledged,
    catalogs,
    recurrenceImpact,
    recurrencePreview,
    self,
    stale,
    applyTemplate,
    checkAvailability,
    load,
    previewImpact,
    previewRecurrence,
    save,
    setDraft,
    setOverlapAcknowledged: acknowledgeOverlap,
    submitRequest,
  };
}
