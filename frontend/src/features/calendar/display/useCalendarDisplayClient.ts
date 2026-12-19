import type {
  CalendarDisplayFeed,
  CalendarDisplayPairStartResponse,
} from "@family-manager/family-api";
import { calendarDisplayNeedsFullRefresh } from "@family-manager/family-api/models/calendar-display";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatApiError } from "../../../lib/errors";
import {
  createDisplayChallenge,
  createPairingQrUrl,
  displayRefreshDelay,
  isDisplayAbort,
  isDisplayAuthorizationFailure,
  isDisplayMetadataFailure,
} from "./displayLifecycle";
import { displayAuthorizationDeadline, isDisplaySleeping } from "./displayTime";
import type { AuthorizedSnapshot, CalendarDisplayClient } from "./types";
import { useDisplayBoundaryRefresh } from "./useDisplayBoundaryRefresh";
import { useDisplayRequestGuards } from "./useDisplayRequestGuards";
import { useDisplayWakeLock } from "./useDisplayWakeLock";
export const DISPLAY_ID_STORAGE = "family-manager.calendar-display-id";
export function useCalendarDisplayClient({
  client,
  now,
}: {
  client: CalendarDisplayClient;
  now: () => Date;
}) {
  const [deviceName, setDeviceName] = useState("Kitchen display");
  const [pairing, setPairing] =
    useState<CalendarDisplayPairStartResponse | null>(null);
  const [displayId, setDisplayIdState] = useState<string | null>(() =>
    localStorage.getItem(DISPLAY_ID_STORAGE),
  );
  const [feed, setFeed] = useState<CalendarDisplayFeed | null>(null);
  const [clock, setClock] = useState(now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [sleeping, setSleeping] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const displayIdRef = useRef(displayId);
  const snapshotRef = useRef<AuthorizedSnapshot | null>(null);
  const policyRef = useRef<CalendarDisplayFeed["policy"] | null>(null);
  const sleepingRef = useRef(false);
  const challengeRef = useRef(createDisplayChallenge());
  const generationRef = useRef(0);
  const mountedRef = useRef(false);
  const feedTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const feedAbortRef = useRef<AbortController | null>(null);
  const pairingAbortRef = useRef<AbortController | null>(null);
  const qrUrlRef = useRef<string | null>(null);
  const loadFeedRef = useRef<(id: string, full: boolean) => void>(
    () => undefined,
  );
  const {
    cancelTransition: cancelBoundaryTransition,
    transition: boundaryTransition,
  } = useDisplayBoundaryRefresh({
    displayId,
    displayIdRef,
    feed,
    feedAbortRef,
    feedTimerRef,
    generationRef,
    loadFeedRef,
    mountedRef,
    now,
    setFeed,
    setStale,
    snapshotRef,
  });
  const { isFeedCurrent, isPairingCurrent } = useDisplayRequestGuards(
    mountedRef,
    generationRef,
    displayIdRef,
    pairingAbortRef,
  );
  const setDisplayId = useCallback((value: string | null) => {
    displayIdRef.current = value;
    setDisplayIdState(value);
  }, []);
  const clearTimers = useCallback(() => {
    if (feedTimerRef.current !== null)
      window.clearTimeout(feedTimerRef.current);
    if (pollTimerRef.current !== null)
      window.clearTimeout(pollTimerRef.current);
    feedTimerRef.current = null;
    pollTimerRef.current = null;
  }, []);
  const clearQr = useCallback(() => {
    if (qrUrlRef.current !== null) URL.revokeObjectURL(qrUrlRef.current);
    qrUrlRef.current = null;
    setQrUrl(null);
  }, []);
  const { releaseWakeLock, requestWakeLock } = useDisplayWakeLock({
    displayIdRef,
    mountedRef,
    sleepingRef,
  });
  const invalidateRequests = useCallback(() => {
    generationRef.current += 1;
    clearTimers();
    feedAbortRef.current?.abort();
    pairingAbortRef.current?.abort();
    feedAbortRef.current = null;
    pairingAbortRef.current = null;
  }, [clearTimers]);
  const scheduleFeed = useCallback(
    (id: string, full: boolean, delay: number) => {
      if (feedTimerRef.current !== null)
        window.clearTimeout(feedTimerRef.current);
      feedTimerRef.current = window.setTimeout(
        () => loadFeedRef.current(id, full),
        delay,
      );
    },
    [],
  );
  const resetToPairing = useCallback(() => {
    cancelBoundaryTransition();
    invalidateRequests();
    snapshotRef.current = null;
    policyRef.current = null;
    sleepingRef.current = false;
    setSleeping(false);
    setFeed(null);
    setStale(false);
    setDisplayId(null);
    localStorage.removeItem(DISPLAY_ID_STORAGE);
    setPairing(null);
    clearQr();
    challengeRef.current = createDisplayChallenge();
    void releaseWakeLock();
  }, [
    cancelBoundaryTransition,
    clearQr,
    invalidateRequests,
    releaseWakeLock,
    setDisplayId,
  ]);
  const loadFeed = useCallback(
    async (id: string, full: boolean) => {
      if (
        displayIdRef.current !== id ||
        document.visibilityState !== "visible" ||
        feedAbortRef.current !== null
      )
        return;
      const generation = generationRef.current;
      const snapshot = snapshotRef.current;
      const controller = new AbortController();
      feedAbortRef.current = controller;
      try {
        const result = await client.calendarDisplayFeed(
          full || snapshot === null
            ? { display_id: id }
            : {
                display_id: id,
                known_policy_version: snapshot.feed.policy_version,
                if_none_match: snapshot.etag,
              },
          { signal: controller.signal },
        );
        if (!isFeedCurrent(generation, id, controller)) return;
        const currentTime = now();
        if ("not_modified" in result) {
          const current = snapshotRef.current;
          if (
            full ||
            current === null ||
            result.etag !== current.etag ||
            result.policy_version !== current.feed.policy_version ||
            current.authorizationDeadline <= currentTime.getTime() ||
            Date.parse(result.credential_expires_at) <= currentTime.getTime()
          ) {
            cancelBoundaryTransition();
            setFeed(null);
            snapshotRef.current = null;
            scheduleFeed(id, true, 10_000);
            return;
          }
          current.authorizedAt = currentTime.getTime();
          current.authorizationDeadline = Math.min(
            Date.parse(current.feed.valid_until),
            Date.parse(result.credential_expires_at),
          );
          setStale(false);
          setError(null);
          if (!isDisplaySleeping(current.feed.policy, currentTime)) {
            setFeed(current.feed);
            const needsFullRefresh = calendarDisplayNeedsFullRefresh(
              current.authorizationDeadline,
              currentTime.getTime(),
              result.refresh_after_seconds,
            );
            scheduleFeed(
              id,
              needsFullRefresh,
              displayRefreshDelay(result.refresh_after_seconds),
            );
            void requestWakeLock();
          }
          return;
        }
        if (
          displayAuthorizationDeadline(result.feed) <= currentTime.getTime() ||
          Date.parse(result.credential_expires_at) <= currentTime.getTime()
        ) {
          cancelBoundaryTransition();
          snapshotRef.current = null;
          setFeed(null);
          scheduleFeed(id, true, 10_000);
          return;
        }
        policyRef.current = result.feed.policy;
        const shouldSleep = isDisplaySleeping(result.feed.policy, currentTime);
        sleepingRef.current = shouldSleep;
        setSleeping(shouldSleep);
        setStale(false);
        setError(null);
        if (shouldSleep) {
          snapshotRef.current = null;
          setFeed(null);
          void releaseWakeLock();
          return;
        }
        snapshotRef.current = {
          feed: result.feed,
          etag: result.etag,
          authorizedAt: currentTime.getTime(),
          authorizationDeadline: Math.min(
            displayAuthorizationDeadline(result.feed),
            Date.parse(result.credential_expires_at),
          ),
        };
        setFeed(result.feed);
        scheduleFeed(
          id,
          false,
          displayRefreshDelay(result.refresh_after_seconds),
        );
        void requestWakeLock();
      } catch (feedError: unknown) {
        if (
          !isFeedCurrent(generation, id, controller) ||
          isDisplayAbort(feedError)
        )
          return;
        if (isDisplayAuthorizationFailure(feedError)) {
          resetToPairing();
          return;
        }
        if (isDisplayMetadataFailure(feedError)) {
          cancelBoundaryTransition();
          snapshotRef.current = null;
          setFeed(null);
          setStale(false);
          setError("Display response could not be verified. Reconnecting…");
          scheduleFeed(id, true, 10_000);
          return;
        }
        cancelBoundaryTransition();
        setError(formatApiError(feedError));
        scheduleFeed(id, snapshotRef.current === null, 30_000);
      } finally {
        if (feedAbortRef.current === controller) feedAbortRef.current = null;
      }
    },
    [
      client,
      cancelBoundaryTransition,
      isFeedCurrent,
      now,
      releaseWakeLock,
      requestWakeLock,
      resetToPairing,
      scheduleFeed,
    ],
  );
  loadFeedRef.current = (id, full) => void loadFeed(id, full);
  const suspend = useCallback(() => {
    cancelBoundaryTransition();
    invalidateRequests();
    snapshotRef.current = null;
    setFeed(null);
    setStale(false);
    void releaseWakeLock();
  }, [cancelBoundaryTransition, invalidateRequests, releaseWakeLock]);
  const resume = useCallback(() => {
    invalidateRequests();
    snapshotRef.current = null;
    setFeed(null);
    setStale(false);
    const id = displayIdRef.current;
    if (id !== null) loadFeedRef.current(id, true);
  }, [invalidateRequests]);
  useEffect(() => {
    mountedRef.current = true;
    const onVisibility = () => {
      if (document.visibilityState === "visible") resume();
      else suspend();
    };
    const onPageHide = () => suspend();
    const onPageShow = () => resume();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    if (document.visibilityState === "visible" && displayIdRef.current !== null)
      loadFeedRef.current(displayIdRef.current, true);
    return () => {
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      invalidateRequests();
      clearQr();
      void releaseWakeLock();
    };
  }, [clearQr, invalidateRequests, releaseWakeLock, resume, suspend]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const currentTime = now();
      setClock(currentTime);
      const policy = policyRef.current;
      if (policy !== null) {
        const shouldSleep = isDisplaySleeping(policy, currentTime);
        if (shouldSleep && !sleepingRef.current) {
          sleepingRef.current = true;
          setSleeping(true);
          suspend();
          return;
        }
        if (!shouldSleep && sleepingRef.current) {
          sleepingRef.current = false;
          setSleeping(false);
          if (document.visibilityState === "visible") resume();
          return;
        }
      }
      const snapshot = snapshotRef.current;
      if (snapshot === null || sleepingRef.current) return;
      const age = currentTime.getTime() - snapshot.authorizedAt;
      setStale(age >= 90_000);
      if (age >= 300_000) {
        snapshotRef.current = null;
        setFeed(null);
        setStale(false);
        const id = displayIdRef.current;
        if (id !== null) {
          feedAbortRef.current?.abort();
          feedAbortRef.current = null;
          loadFeedRef.current(id, true);
        }
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [now, resume, suspend]);
  const pollPairing = useCallback(
    async (
      current: CalendarDisplayPairStartResponse,
      controller: AbortController,
      generation: number,
    ) => {
      try {
        const result = await client.calendarDisplayPairPoll(
          {
            pairing_id: current.pairing_id,
            device_challenge: challengeRef.current,
          },
          { signal: controller.signal },
        );
        if (!isPairingCurrent(generation, controller)) return;
        if (result.status === "pending") {
          pollTimerRef.current = window.setTimeout(
            () => void pollPairing(current, controller, generation),
            Math.max(current.poll_interval_seconds, result.poll_after_seconds) *
              1_000,
          );
          return;
        }
        const exchanged = await client.calendarDisplayPairExchange(
          {
            pairing_id: current.pairing_id,
            device_challenge: challengeRef.current,
            exchange_token: result.exchange_token,
          },
          { signal: controller.signal },
        );
        if (!isPairingCurrent(generation, controller)) return;
        setDisplayId(exchanged.display_id);
        localStorage.setItem(DISPLAY_ID_STORAGE, exchanged.display_id);
        setPairing(null);
        clearQr();
        pairingAbortRef.current = null;
        loadFeedRef.current(exchanged.display_id, true);
      } catch (pollError: unknown) {
        if (
          !isPairingCurrent(generation, controller) ||
          isDisplayAbort(pollError)
        )
          return;
        setError(`Pairing stopped: ${formatApiError(pollError)}`);
        setPairing(null);
        clearQr();
        challengeRef.current = createDisplayChallenge();
        pairingAbortRef.current = null;
      }
    },
    [clearQr, client, isPairingCurrent, setDisplayId],
  );
  const beginPairing = useCallback(async () => {
    setBusy(true);
    setError(null);
    invalidateRequests();
    clearQr();
    challengeRef.current = createDisplayChallenge();
    const generation = generationRef.current;
    const controller = new AbortController();
    pairingAbortRef.current = controller;
    try {
      const started = await client.calendarDisplayPairStart(
        {
          device_name: deviceName.trim(),
          device_challenge: challengeRef.current,
          capabilities: {
            orientations: ["landscape", "portrait"],
            wake_lock: "wakeLock" in navigator,
            fullscreen: document.fullscreenEnabled,
          },
        },
        { signal: controller.signal },
      );
      if (!isPairingCurrent(generation, controller)) return;
      setPairing(started);
      void createPairingQrUrl(client, controller.signal, () =>
        isPairingCurrent(generation, controller),
      ).then((url) => {
        if (url !== null && isPairingCurrent(generation, controller)) {
          clearQr();
          qrUrlRef.current = url;
          setQrUrl(url);
        }
      });
      void pollPairing(started, controller, generation);
    } catch (pairError: unknown) {
      if (
        !isPairingCurrent(generation, controller) ||
        isDisplayAbort(pairError)
      )
        return;
      setError(`Could not start pairing: ${formatApiError(pairError)}`);
      pairingAbortRef.current = null;
    } finally {
      if (mountedRef.current && generation === generationRef.current)
        setBusy(false);
    }
  }, [
    clearQr,
    client,
    deviceName,
    invalidateRequests,
    isPairingCurrent,
    pollPairing,
  ]);
  const cancelPairing = useCallback(() => {
    invalidateRequests();
    setPairing(null);
    setError(null);
    clearQr();
    challengeRef.current = createDisplayChallenge();
  }, [clearQr, invalidateRequests]);
  const unpair = useCallback(() => {
    const id = displayIdRef.current;
    if (id === null) return;
    resetToPairing();
    void client
      .calendarDisplayUnpair({ display_id: id })
      .catch(() => undefined);
  }, [client, resetToPairing]);
  return {
    beginPairing,
    boundaryTransition,
    busy,
    cancelPairing,
    clock,
    deviceName,
    displayId,
    error,
    feed,
    pairing,
    qrUrl,
    setDeviceName,
    sleeping,
    stale,
    unpair,
  };
}
