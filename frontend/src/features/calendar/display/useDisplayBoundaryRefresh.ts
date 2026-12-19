import type { CalendarDisplayFeed } from "@family-manager/family-api";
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
} from "./displayBoundary";
import { displayAuthorizationDeadline } from "./displayTime";
import type { AuthorizedSnapshot } from "./types";

type BoundaryTransition = { timezone: string } | null;

export function useDisplayBoundaryRefresh({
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
}: {
  displayId: string | null;
  displayIdRef: MutableRefObject<string | null>;
  feed: CalendarDisplayFeed | null;
  feedAbortRef: MutableRefObject<AbortController | null>;
  feedTimerRef: MutableRefObject<number | null>;
  generationRef: MutableRefObject<number>;
  loadFeedRef: MutableRefObject<(id: string, full: boolean) => void>;
  mountedRef: MutableRefObject<boolean>;
  now: () => Date;
  setFeed: Dispatch<SetStateAction<CalendarDisplayFeed | null>>;
  setStale: Dispatch<SetStateAction<boolean>>;
  snapshotRef: MutableRefObject<AuthorizedSnapshot | null>;
}) {
  const [transition, setTransition] = useState<BoundaryTransition>(null);
  const boundaryTimer = useRef<number | null>(null);
  const transitionTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);

  const clearTransitionTimers = useCallback(() => {
    if (transitionTimer.current !== null)
      window.clearTimeout(transitionTimer.current);
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    transitionTimer.current = null;
    retryTimer.current = null;
  }, []);

  const cancelTransition = useCallback(() => {
    clearTransitionTimers();
    setTransition(null);
  }, [clearTransitionTimers]);

  useEffect(() => {
    if (boundaryTimer.current !== null)
      window.clearTimeout(boundaryTimer.current);
    boundaryTimer.current = null;
    if (feed === null || displayId === null) return;
    cancelTransition();
    const deadline = displayAuthorizationDeadline(feed);
    const scheduledGeneration = generationRef.current;
    boundaryTimer.current = window.setTimeout(
      () => {
        if (
          !mountedRef.current ||
          document.visibilityState !== "visible" ||
          displayIdRef.current !== displayId ||
          generationRef.current !== scheduledGeneration ||
          snapshotRef.current?.feed !== feed
        )
          return;
        if (feedTimerRef.current !== null)
          window.clearTimeout(feedTimerRef.current);
        feedTimerRef.current = null;
        snapshotRef.current = null;
        setFeed(null);
        setStale(false);
        const midnight = isHouseholdMidnightBoundary(feed, deadline);
        setTransition(midnight ? { timezone: feed.timezone } : null);
        feedAbortRef.current?.abort();
        feedAbortRef.current = null;
        loadFeedRef.current(displayId, true);
        if (!midnight) return;
        transitionTimer.current = window.setTimeout(() => {
          setTransition(null);
          feedAbortRef.current?.abort();
          feedAbortRef.current = null;
          retryTimer.current = window.setTimeout(
            () => loadFeedRef.current(displayId, true),
            DISPLAY_BOUNDARY_REFRESH_LIMIT_MS,
          );
        }, DISPLAY_BOUNDARY_REFRESH_LIMIT_MS);
      },
      Math.max(0, deadline - now().getTime()),
    );
    return () => {
      if (boundaryTimer.current !== null)
        window.clearTimeout(boundaryTimer.current);
      boundaryTimer.current = null;
    };
  }, [
    cancelTransition,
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
  ]);

  useEffect(
    () => () => {
      if (boundaryTimer.current !== null)
        window.clearTimeout(boundaryTimer.current);
      clearTransitionTimers();
    },
    [clearTransitionTimers],
  );

  return { cancelTransition, transition };
}
