import * as Print from "expo-print";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api/client";
import { formatError } from "../../../utils/format";
import {
  assertCalendarPrintConsent,
  buildCalendarPrintDocument,
  buildCalendarPrintHtml,
  calendarPrintSnapshotKey,
  type CalendarPrintDocument,
  type CalendarPrintInput,
} from "../lib/calendarPrint";

type PrintParameters = CalendarPrintInput & {
  accountKey: string;
  enabled: boolean;
  onAccessRevoked: () => void;
  snapshotReady: boolean;
};

type Preview = {
  accountKey: string;
  document: CalendarPrintDocument;
  snapshotKey: string;
};

type Feedback = {
  accountKey: string;
  text: string;
};

export function useCalendarPrint(parameters: PrintParameters) {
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
    if (
      !mounted.current ||
      activeAttempt.current ||
      !value.enabled ||
      !value.snapshotReady
    )
      return;
    try {
      const snapshotKey = calendarPrintSnapshotKey(value);
      const nextPreview = {
        accountKey: value.accountKey,
        document: buildCalendarPrintDocument(value),
        snapshotKey,
      };
      livePreview.current = nextPreview;
      setPreview(nextPreview);
      setError(null);
      setMessage(null);
    } catch (caught) {
      setError({
        accountKey: value.accountKey,
        text: `Could not preview schedule: ${formatError(caught)}`,
      });
    }
  }, []);

  const closePreview = useCallback(() => {
    if (
      activeAttempt.current ||
      !preview ||
      livePreview.current !== preview
    )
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
    if (preview.accountKey !== started.accountKey) return;
    const snapshotKey = calendarPrintSnapshotKey(started);
    if (
      !started.enabled ||
      !started.snapshotReady ||
      snapshotKey !== preview.snapshotKey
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
    const authenticationGeneration = apiClient.authenticationGeneration;
    const controller = new AbortController();
    activeAttempt.current = attempt;
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError(null);
    setMessage(null);
    const ownsAttempt = () => {
      const value = current.current;
      return (
        mounted.current &&
        activeAttempt.current === attempt &&
        generation.current === owner &&
        value.accountKey === accountKey &&
        preview.accountKey === accountKey &&
        livePreview.current === preview &&
        !controller.signal.aborted
      );
    };
    const isCurrent = () => {
      const value = current.current;
      return (
        ownsAttempt() &&
        value.enabled &&
        value.snapshotReady &&
        apiClient.authenticationGeneration === authenticationGeneration &&
        calendarPrintSnapshotKey(value) === preview.snapshotKey
      );
    };

    try {
      const consent = await apiClient.calendarExportConsent({
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      assertCalendarPrintConsent(consent, started);
      if (!isCurrent()) return;
      await Print.printAsync({ html: buildCalendarPrintHtml(preview.document) });
      if (isCurrent())
        setMessage({
          accountKey,
          text: "Print/Save dialog opened.",
        });
    } catch (caught) {
      if (
        (caught as { name?: string }).name === "AbortError" ||
        !isCurrent()
      )
        return;
      if (
        caught instanceof ApiClientError &&
        (caught.status === 401 || caught.status === 403)
      )
        started.onAccessRevoked();
      if (ownsAttempt())
        setError({
          accountKey,
          text: `Could not print or save schedule: ${formatError(caught)}`,
        });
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
