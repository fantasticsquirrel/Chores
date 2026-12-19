import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import type { CalendarEventProposalInput } from "../lib/calendarEventProposal";
import { calendarOperationId } from "../lib/calendarPageHelpers";

type Context = {
  sessionKey: string;
  onAccessLoss: () => void;
  onCreated: () => Promise<unknown> | unknown;
  onSuccess: () => void;
};

type Attempt = {
  fingerprint: string;
  operationId: string;
};

export function useCalendarEventProposal(context: Context) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const generation = useRef(0);
  const attempt = useRef<Attempt | null>(null);
  const controller = useRef<AbortController | null>(null);
  const callbacks = useRef(context);
  callbacks.current = context;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      controller.current?.abort();
    };
  }, []);

  useEffect(() => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = null;
    attempt.current = null;
    busyRef.current = false;
    setBusy(false);
    setError(null);
  }, [context.sessionKey]);

  const submit = useCallback(async (input: CalendarEventProposalInput) => {
    if (busyRef.current || !mounted.current) return false;
    const fingerprint = JSON.stringify(input);
    if (attempt.current?.fingerprint !== fingerprint) {
      attempt.current = {
        fingerprint,
        operationId: calendarOperationId("event-proposal"),
      };
    }
    const activeAttempt = attempt.current;
    const request = ++generation.current;
    const requestController = new AbortController();
    controller.current = requestController;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const isCurrent = () =>
      mounted.current &&
      generation.current === request &&
      !requestController.signal.aborted;
    try {
      await apiClient.calendarRequestCreate(
        { operation_id: activeAttempt.operationId, ...input },
        { signal: requestController.signal },
      );
      if (!isCurrent()) return false;
      await callbacks.current.onCreated();
      if (!isCurrent()) return false;
      attempt.current = null;
      callbacks.current.onSuccess();
      return true;
    } catch (submitError: unknown) {
      if (!isCurrent()) return false;
      if (
        submitError instanceof ApiClientError &&
        [401, 403].includes(submitError.status)
      ) {
        callbacks.current.onAccessLoss();
        return false;
      }
      if ((submitError as { name?: string }).name !== "AbortError") {
        setError(formatApiError(submitError));
      }
      return false;
    } finally {
      if (isCurrent()) {
        controller.current = null;
        busyRef.current = false;
        setBusy(false);
      }
    }
  }, []);

  return { busy, error, submit };
}
