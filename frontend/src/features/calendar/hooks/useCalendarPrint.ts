import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import {
  assertCalendarPrintConsent,
  buildCalendarPrintDocument,
  CalendarPrintAccountChangedError,
  calendarPrintSnapshotKey,
  type CalendarPrintDocument,
  type CalendarPrintInput,
} from "../lib/calendarPrint";

export type CalendarPrintParameters = CalendarPrintInput & {
  enabled: boolean;
  onAccountChanged?: (message: string) => void;
  onAccessRevoked: () => void;
  snapshotReady: boolean;
  unavailableReason?: string;
};

type Preview = {
  accountKey: string;
  document: CalendarPrintDocument;
  snapshotKey: string;
};

type Feedback = { accountKey: string; text: string };

export function useCalendarPrint(parameters: CalendarPrintParameters) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Feedback | null>(null);
  const [message, setMessage] = useState<Feedback | null>(null);
  const current = useRef(parameters);
  current.current = parameters;
  const livePreview = useRef<Preview | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const request = useRef<AbortController | null>(null);
  const activeAttempt = useRef<symbol | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      request.current?.abort();
      request.current = null;
      activeAttempt.current = null;
      livePreview.current = null;
    };
  }, []);

  useEffect(() => {
    generation.current += 1;
    request.current?.abort();
    request.current = null;
    activeAttempt.current = null;
    livePreview.current = null;
    setPreview(null);
    setBusy(false);
    setError(null);
    setMessage(null);
  }, [parameters.accountKey]);

  const openPreview = useCallback(() => {
    const value = current.current;
    if (!mounted.current || activeAttempt.current) return;
    if (!value.enabled || !value.snapshotReady) {
      setError({
        accountKey: value.accountKey,
        text:
          value.unavailableReason ??
          "Wait for a complete, current Calendar range before printing.",
      });
      return;
    }
    try {
      const next = {
        accountKey: value.accountKey,
        document: buildCalendarPrintDocument(value),
        snapshotKey: calendarPrintSnapshotKey(value),
      };
      livePreview.current = next;
      setPreview(next);
      setError(null);
      setMessage(null);
    } catch (caught) {
      setError({
        accountKey: value.accountKey,
        text: `Could not preview schedule: ${formatApiError(caught)}`,
      });
    }
  }, []);

  const closePreview = useCallback(() => {
    if (activeAttempt.current || !preview || livePreview.current !== preview)
      return;
    livePreview.current = null;
    setPreview(null);
    setError(null);
    setMessage(null);
  }, [preview]);

  const printPreview = useCallback(async () => {
    if (
      !mounted.current ||
      activeAttempt.current ||
      !preview ||
      livePreview.current !== preview
    )
      return;
    const started = current.current;
    if (
      preview.accountKey !== started.accountKey ||
      !started.enabled ||
      !started.snapshotReady ||
      calendarPrintSnapshotKey(started) !== preview.snapshotKey
    ) {
      setError({
        accountKey: started.accountKey,
        text: "Calendar access or plans changed since this preview. Review it again before printing.",
      });
      return;
    }

    const attempt = Symbol("calendar-print");
    const owner = generation.current;
    const accountKey = started.accountKey;
    const controller = new AbortController();
    activeAttempt.current = attempt;
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError(null);
    setMessage(null);
    const ownsAttempt = () =>
      mounted.current &&
      activeAttempt.current === attempt &&
      generation.current === owner &&
      current.current.accountKey === accountKey &&
      preview.accountKey === accountKey &&
      livePreview.current === preview &&
      !controller.signal.aborted;
    const isCurrent = () =>
      ownsAttempt() &&
      current.current.enabled &&
      current.current.snapshotReady &&
      calendarPrintSnapshotKey(current.current) === preview.snapshotKey;

    try {
      const consent = await apiClient.calendarExportConsent({
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      assertCalendarPrintConsent(consent, started);
      if (!isCurrent()) return;
      window.print();
      if (isCurrent())
        setMessage({ accountKey, text: "Print/Save dialog opened." });
    } catch (caught) {
      if ((caught as { name?: string }).name === "AbortError" || !ownsAttempt())
        return;
      livePreview.current = null;
      setPreview(null);
      const failureMessage = `Could not print or save schedule: ${formatApiError(caught)}`;
      if (
        (caught instanceof ApiClientError &&
          (caught.status === 401 || caught.status === 403)) ||
        caught instanceof CalendarPrintAccountChangedError
      ) {
        if (
          caught instanceof CalendarPrintAccountChangedError &&
          started.onAccountChanged
        )
          started.onAccountChanged(failureMessage);
        else started.onAccessRevoked();
      }
      if (
        !(caught instanceof CalendarPrintAccountChangedError) ||
        !started.onAccountChanged
      )
        setError({ accountKey, text: failureMessage });
    } finally {
      if (activeAttempt.current === attempt) {
        activeAttempt.current = null;
        if (request.current === controller) request.current = null;
        if (mounted.current && generation.current === owner) setBusy(false);
      }
    }
  }, [preview]);

  const visiblePreview =
    preview?.accountKey === parameters.accountKey ? preview : null;
  return {
    busy,
    closePreview,
    error: error?.accountKey === parameters.accountKey ? error.text : null,
    message:
      message?.accountKey === parameters.accountKey ? message.text : null,
    openPreview,
    preview: visiblePreview?.document ?? null,
    printPreview,
  };
}
