import AsyncStorage from "@react-native-async-storage/async-storage";
import type { CalendarDisplayFeed } from "@family-manager/family-api/models/calendar";
import { calendarDisplayNeedsFullRefresh } from "@family-manager/family-api/models/calendar-display";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { apiClient } from "../../api/client";
import { SafeAreaScreen } from "../../components/SafeAreaScreen";
import { CalendarDisplayBoundaryView } from "../../features/calendar/display/CalendarDisplayBoundaryView";
import {
  CalendarDisplayPairingView,
  type PairingState,
} from "../../features/calendar/display/CalendarDisplayPairingView";
import { PairedCalendarDisplay } from "../../features/calendar/display/PairedCalendarDisplay";
import {
  authorizationFailed,
  createDisplayChallenge,
  displayMetadataFailed,
  displayFeedIsValid,
  isDisplayAppActive,
} from "../../features/calendar/display/displayLifecycle";
import { loadNativePairingQr } from "../../features/calendar/display/pairingQr";
import { useNativeDisplayBoundary } from "../../features/calendar/display/useNativeDisplayBoundary";
import { formatError } from "../../utils/format";
const DISPLAY_ID_KEY = "family-manager-calendar-display-id";
const DISPLAY_CHALLENGE_KEY = "family-manager-calendar-display-pairing";
const STALE_AFTER_MS = 90_000;
export function CalendarDisplayScreen({ onExit }: { onExit: () => void }) {
  const [deviceName, setDeviceName] = useState("Kitchen display");
  const [displayId, setDisplayId] = useState<string | null>(null);
  const [pairing, setPairing] = useState<PairingState | null>(null);
  const [pairingQr, setPairingQr] = useState<string | null>(null);
  const [feed, setFeed] = useState<CalendarDisplayFeed | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [appActive, setAppActive] = useState(
    isDisplayAppActive(AppState.currentState),
  );
  const displayIdRef = useRef<string | null>(null);
  const pairingRef = useRef<PairingState | null>(null);
  const feedRef = useRef<CalendarDisplayFeed | null>(null);
  const etagRef = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pairingExpiryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pairingQrRequest = useRef<AbortController | null>(null);
  const feedAbort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const activeRef = useRef(isDisplayAppActive(AppState.currentState));
  const generation = useRef(0);
  const feedInFlight = useRef(false);
  const feedResumePending = useRef(false);
  const pairInFlight = useRef(false);
  const pairResumePending = useRef(false);
  const lastAuthorized = useRef<number | null>(null);
  const loadFeedRef = useRef<(id: string, full?: boolean) => void>(
    () => undefined,
  );
  const {
    cancelTransition: cancelBoundaryTransition,
    timezone: boundaryTimezone,
  } = useNativeDisplayBoundary({
    active: appActive,
    alive,
    displayId,
    displayIdRef,
    etagRef,
    feed,
    feedAbortRef: feedAbort,
    feedInFlight,
    feedRef,
    feedResumePending,
    generation,
    lastAuthorized,
    loadFeedRef,
    setBusy,
    setError,
    setFeed,
    setStale,
    timer,
  });
  function cancelTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }
  function blankFeed() {
    feedRef.current = null;
    etagRef.current = null;
    lastAuthorized.current = null;
    setFeed(null);
    setStale(false);
  }
  const clearPairingArtifacts = useCallback(() => {
    pairingQrRequest.current?.abort();
    pairingQrRequest.current = null;
    if (pairingExpiryTimer.current) clearTimeout(pairingExpiryTimer.current);
    pairingExpiryTimer.current = null;
    setPairingQr(null);
  }, []);
  const resetPairing = useCallback(async () => {
    cancelBoundaryTransition();
    generation.current += 1;
    cancelTimer();
    feedResumePending.current = false;
    pairResumePending.current = false;
    clearPairingArtifacts();
    displayIdRef.current = null;
    pairingRef.current = null;
    blankFeed();
    setDisplayId(null);
    setPairing(null);
    await Promise.all([
      AsyncStorage.removeItem(DISPLAY_ID_KEY),
      SecureStore.deleteItemAsync(DISPLAY_CHALLENGE_KEY),
      apiClient.clearCalendarDisplayCredential(),
    ]);
  }, [cancelBoundaryTransition, clearPairingArtifacts]);
  const requestPairingQr = useCallback(
    (state: PairingState, requestGeneration: number) => {
      pairingQrRequest.current?.abort();
      setPairingQr(null);
      const controller = new AbortController();
      pairingQrRequest.current = controller;
      const current = () =>
        alive.current &&
        activeRef.current &&
        requestGeneration === generation.current &&
        pairingRef.current?.pairingId === state.pairingId;
      void loadNativePairingQr(
        apiClient,
        apiClient.apiBaseUrl,
        controller.signal,
        current,
      ).then((uri) => {
        if (uri && current()) setPairingQr(uri);
        if (pairingQrRequest.current === controller) {
          pairingQrRequest.current = null;
        }
      });
    },
    [],
  );
  const loadFeed = useCallback(
    async (id: string, full = false) => {
      if (!activeRef.current || !alive.current) return;
      if (feedInFlight.current) {
        if (full) feedResumePending.current = true;
        return;
      }
      feedInFlight.current = true;
      const requestGeneration = generation.current;
      const controller = new AbortController();
      feedAbort.current = controller;
      const current = () =>
        alive.current &&
        activeRef.current &&
        requestGeneration === generation.current &&
        displayIdRef.current === id;
      try {
        const currentFeed = feedRef.current;
        const response = await apiClient.calendarDisplayFeed(
          {
            display_id: id,
            if_none_match:
              !full && currentFeed ? (etagRef.current ?? undefined) : undefined,
            known_policy_version:
              !full && currentFeed ? currentFeed.policy_version : undefined,
          },
          { signal: controller.signal },
        );
        if (!current()) return;
        let delay: number;
        let nextRequestIsFull = false;
        if ("not_modified" in response) {
          delay = response.refresh_after_seconds;
          const retained = feedRef.current;
          const now = Date.now();
          if (
            !retained ||
            response.etag !== etagRef.current ||
            response.policy_version !== retained.policy_version ||
            !displayFeedIsValid(retained, now) ||
            !Number.isFinite(Date.parse(response.credential_expires_at)) ||
            Date.parse(response.credential_expires_at) <= now
          ) {
            cancelBoundaryTransition();
            blankFeed();
            timer.current = setTimeout(() => {
              void loadFeed(id, true);
            }, 0);
            return;
          }
          etagRef.current = response.etag;
          nextRequestIsFull = calendarDisplayNeedsFullRefresh(
            Math.min(
              Date.parse(retained.valid_until),
              Date.parse(response.credential_expires_at),
            ),
            now,
            delay,
          );
        } else {
          delay = response.refresh_after_seconds;
          if (!displayFeedIsValid(response.feed)) {
            cancelBoundaryTransition();
            blankFeed();
            setError("Display authorization expired. Reconnecting…");
            timer.current = setTimeout(() => {
              void loadFeed(id, true);
            }, 10_000);
            return;
          }
          feedRef.current = response.feed;
          etagRef.current = response.etag;
          setFeed(response.feed);
        }
        lastAuthorized.current = Date.now();
        setStale(false);
        setError(null);
        const jitter = 0.9 + Math.random() * 0.2;
        timer.current = setTimeout(
          () => {
            void loadFeed(id, nextRequestIsFull);
          },
          Math.max(10, delay) * 1000 * jitter,
        );
      } catch (caught) {
        if (!current()) return;
        cancelBoundaryTransition();
        if (authorizationFailed(caught)) {
          blankFeed();
          await resetPairing();
          if (alive.current) {
            setBusy(false);
            setError(
              "This display is no longer paired. Ask a parent to pair it again.",
            );
          }
        } else if (displayMetadataFailed(caught)) {
          blankFeed();
          setError("Display response could not be verified. Reconnecting…");
          timer.current = setTimeout(() => {
            void loadFeed(id, true);
          }, 10_000);
        } else {
          setError(`Display is offline: ${formatError(caught)}`);
          timer.current = setTimeout(() => {
            void loadFeed(id);
          }, 30_000);
        }
      } finally {
        if (feedAbort.current === controller) feedAbort.current = null;
        feedInFlight.current = false;
        if (
          feedResumePending.current &&
          activeRef.current &&
          displayIdRef.current
        ) {
          feedResumePending.current = false;
          const pendingId = displayIdRef.current;
          timer.current = setTimeout(() => {
            void loadFeed(pendingId, true);
          }, 0);
        }
        if (alive.current && requestGeneration === generation.current)
          setBusy(false);
      }
    },
    [cancelBoundaryTransition, resetPairing],
  );
  loadFeedRef.current = (id, full) => void loadFeed(id, full);
  const poll = useCallback(
    async (state: PairingState, requestGeneration: number) => {
      if (!activeRef.current || pairInFlight.current) {
        pairResumePending.current = true;
        return;
      }
      pairInFlight.current = true;
      const current = () =>
        alive.current &&
        activeRef.current &&
        requestGeneration === generation.current &&
        pairingRef.current?.pairingId === state.pairingId;
      try {
        const response = await apiClient.calendarDisplayPairPoll({
          pairing_id: state.pairingId,
          device_challenge: state.challenge,
        });
        if (!current()) return;
        if (response.status === "pending") {
          const next = { ...state, pollSeconds: response.poll_after_seconds };
          pairingRef.current = next;
          setPairing(next);
          timer.current = setTimeout(() => {
            void poll(next, requestGeneration);
          }, response.poll_after_seconds * 1000);
          return;
        }
        const exchange = await apiClient.calendarDisplayPairExchange({
          pairing_id: state.pairingId,
          device_challenge: state.challenge,
          exchange_token: response.exchange_token,
        });
        if (!current()) return;
        await AsyncStorage.setItem(DISPLAY_ID_KEY, exchange.display_id);
        await SecureStore.deleteItemAsync(DISPLAY_CHALLENGE_KEY);
        if (!current()) return;
        clearPairingArtifacts();
        displayIdRef.current = exchange.display_id;
        pairingRef.current = null;
        setDisplayId(exchange.display_id);
        setPairing(null);
        setBusy(true);
        await loadFeed(exchange.display_id, true);
      } catch (caught) {
        if (!current()) return;
        setError(formatError(caught));
        timer.current = setTimeout(
          () => {
            void poll(state, requestGeneration);
          },
          Math.max(10, state.pollSeconds) * 1000,
        );
      } finally {
        pairInFlight.current = false;
        if (
          pairResumePending.current &&
          activeRef.current &&
          pairingRef.current
        ) {
          pairResumePending.current = false;
          const pending = pairingRef.current;
          const pendingGeneration = generation.current;
          timer.current = setTimeout(() => {
            void poll(pending, pendingGeneration);
          }, 0);
        }
      }
    },
    [clearPairingArtifacts, loadFeed],
  );
  useEffect(() => {
    alive.current = true;
    const bootGeneration = ++generation.current;
    void AsyncStorage.getItem(DISPLAY_ID_KEY).then((id) => {
      if (!alive.current || bootGeneration !== generation.current) return;
      displayIdRef.current = id;
      setDisplayId(id);
      setBusy(false);
      if (id) {
        setBusy(true);
        void loadFeed(id, true);
      }
    });
    const appState = AppState.addEventListener("change", (state) => {
      const nextActive = isDisplayAppActive(state);
      activeRef.current = nextActive;
      setAppActive(nextActive);
      generation.current += 1;
      cancelTimer();
      if (!nextActive) {
        cancelBoundaryTransition();
        feedAbort.current?.abort();
        feedAbort.current = null;
        pairingQrRequest.current?.abort();
        pairingQrRequest.current = null;
        setPairingQr(null);
        blankFeed();
        return;
      }
      if (displayIdRef.current) {
        setBusy(true);
        void loadFeed(displayIdRef.current, true);
      } else if (pairingRef.current) {
        requestPairingQr(pairingRef.current, generation.current);
        void poll(pairingRef.current, generation.current);
      }
    });
    const housekeeping = setInterval(() => {
      const authorizedAt = lastAuthorized.current;
      if (authorizedAt === null || feedRef.current === null) return;
      const now = Date.now();
      setStale(now - authorizedAt >= STALE_AFTER_MS);
      if (now - authorizedAt >= 300_000) blankFeed();
    }, 5_000);
    return () => {
      alive.current = false;
      generation.current += 1;
      cancelTimer();
      clearPairingArtifacts();
      clearInterval(housekeeping);
      appState.remove();
    };
  }, [
    cancelBoundaryTransition,
    clearPairingArtifacts,
    loadFeed,
    poll,
    requestPairingQr,
  ]);
  async function startPairing() {
    if (!deviceName.trim() || busy) return;
    generation.current += 1;
    cancelTimer();
    clearPairingArtifacts();
    const requestGeneration = generation.current;
    setBusy(true);
    setError(null);
    try {
      const challenge = createDisplayChallenge();
      await SecureStore.setItemAsync(DISPLAY_CHALLENGE_KEY, challenge);
      const response = await apiClient.calendarDisplayPairStart({
        device_name: deviceName.trim(),
        device_challenge: challenge,
        capabilities: {
          orientations: ["portrait", "landscape"],
          wake_lock: true,
          fullscreen: true,
        },
      });
      if (!alive.current || requestGeneration !== generation.current) return;
      const next = {
        pairingId: response.pairing_id,
        challenge,
        code: response.user_code,
        expiresAt: response.expires_at,
        pollSeconds: response.poll_interval_seconds,
      };
      pairingRef.current = next;
      setPairing(next);
      requestPairingQr(next, requestGeneration);
      const expiresIn = new Date(next.expiresAt).getTime() - Date.now();
      if (expiresIn <= 0) {
        await resetPairing();
        if (alive.current) setError("Pairing code expired. Start again.");
        return;
      }
      pairingExpiryTimer.current = setTimeout(() => {
        if (alive.current && pairingRef.current?.pairingId === next.pairingId) {
          void resetPairing().then(() => {
            if (alive.current) {
              setBusy(false);
              setError("Pairing code expired. Start again.");
            }
          });
        }
      }, expiresIn);
      timer.current = setTimeout(() => {
        void poll(next, requestGeneration);
      }, response.poll_interval_seconds * 1000);
    } catch (caught) {
      if (alive.current && requestGeneration === generation.current)
        setError(formatError(caught));
    } finally {
      if (alive.current && requestGeneration === generation.current)
        setBusy(false);
    }
  }
  async function unpair() {
    if (!displayId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.calendarDisplayUnpair({ display_id: displayId });
    } catch {
      /* Local credential removal still signs the display out. */
    }
    await resetPairing();
    if (alive.current) setBusy(false);
  }
  return (
    <SafeAreaScreen>
      {boundaryTimezone ? (
        <CalendarDisplayBoundaryView timezone={boundaryTimezone} />
      ) : feed ? (
        <PairedCalendarDisplay
          active={appActive}
          busy={busy}
          feed={feed}
          onExit={onExit}
          onUnpair={() => void unpair()}
          stale={stale}
        />
      ) : (
        <CalendarDisplayPairingView
          busy={busy}
          deviceName={deviceName}
          displayId={displayId}
          error={error}
          onDeviceNameChange={setDeviceName}
          onExit={onExit}
          onResetPairing={resetPairing}
          onStartPairing={startPairing}
          pairing={pairing}
          pairingQr={pairingQr}
        />
      )}
    </SafeAreaScreen>
  );
}
