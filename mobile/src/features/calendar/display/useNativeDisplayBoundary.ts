import type { CalendarDisplayFeed } from "@family-manager/family-api/models/calendar";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  DISPLAY_BOUNDARY_REFRESH_LIMIT_MS,
  isHouseholdMidnightBoundary,
} from "./displayLifecycle";

type Timer = ReturnType<typeof setTimeout>;

export function useNativeDisplayBoundary({
  active,
  alive,
  displayId,
  displayIdRef,
  etagRef,
  feed,
  feedAbortRef,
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
}: {
  active: boolean;
  alive: MutableRefObject<boolean>;
  displayId: string | null;
  displayIdRef: MutableRefObject<string | null>;
  etagRef: MutableRefObject<string | null>;
  feed: CalendarDisplayFeed | null;
  feedAbortRef: MutableRefObject<AbortController | null>;
  feedInFlight: MutableRefObject<boolean>;
  feedRef: MutableRefObject<CalendarDisplayFeed | null>;
  feedResumePending: MutableRefObject<boolean>;
  generation: MutableRefObject<number>;
  lastAuthorized: MutableRefObject<number | null>;
  loadFeedRef: MutableRefObject<(id: string, full?: boolean) => void>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setFeed: Dispatch<SetStateAction<CalendarDisplayFeed | null>>;
  setStale: Dispatch<SetStateAction<boolean>>;
  timer: MutableRefObject<Timer | null>;
}) {
  const [timezone, setTimezone] = useState<string | null>(null);
  const boundaryTimer = useRef<Timer | null>(null);
  const transitionTimer = useRef<Timer | null>(null);

  const cancelTransition = useCallback(() => {
    if (transitionTimer.current) clearTimeout(transitionTimer.current);
    transitionTimer.current = null;
    setTimezone((current) => (current === null ? current : null));
  }, []);

  useEffect(() => {
    if (boundaryTimer.current) clearTimeout(boundaryTimer.current);
    boundaryTimer.current = null;
    if (!active || !displayId) {
      cancelTransition();
      return;
    }
    if (!feed) return;
    cancelTransition();
    const deadline = Math.min(
      Date.parse(feed.valid_until),
      Date.parse(feed.credential_expires_at),
    );
    const scheduledGeneration = generation.current;
    const delay = Math.max(0, deadline - Date.now());
    if (delay > 2_147_483_647) return;
    boundaryTimer.current = setTimeout(() => {
      if (
        !alive.current ||
        !active ||
        displayIdRef.current !== displayId ||
        generation.current !== scheduledGeneration ||
        feedRef.current !== feed
      )
        return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      generation.current += 1;
      feedRef.current = null;
      etagRef.current = null;
      lastAuthorized.current = null;
      setFeed(null);
      setStale(false);
      setBusy(true);
      setError(null);
      const midnight = isHouseholdMidnightBoundary(feed, deadline);
      setTimezone(midnight ? feed.timezone : null);
      feedResumePending.current = feedInFlight.current;
      feedAbortRef.current?.abort();
      feedAbortRef.current = null;
      if (!feedInFlight.current) loadFeedRef.current(displayId, true);
      if (!midnight) return;
      transitionTimer.current = setTimeout(() => {
        setTimezone(null);
        setError("Reconnecting securely…");
        generation.current += 1;
        feedResumePending.current = feedInFlight.current;
        feedAbortRef.current?.abort();
        feedAbortRef.current = null;
        if (!feedInFlight.current) loadFeedRef.current(displayId, true);
      }, DISPLAY_BOUNDARY_REFRESH_LIMIT_MS);
    }, delay);
    return () => {
      if (boundaryTimer.current) clearTimeout(boundaryTimer.current);
      boundaryTimer.current = null;
    };
  }, [
    active,
    alive,
    cancelTransition,
    displayId,
    displayIdRef,
    etagRef,
    feed,
    feedAbortRef,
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
  ]);

  useEffect(
    () => () => {
      if (boundaryTimer.current) clearTimeout(boundaryTimer.current);
      if (transitionTimer.current) clearTimeout(transitionTimer.current);
    },
    [],
  );

  return { cancelTransition, timezone };
}
