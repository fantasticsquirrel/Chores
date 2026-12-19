import { useCallback, useRef, type MutableRefObject } from "react";

import type { WakeLockSentinelLike } from "./types";

export function useDisplayWakeLock({
  displayIdRef,
  mountedRef,
  sleepingRef,
}: {
  displayIdRef: MutableRefObject<string | null>;
  mountedRef: MutableRefObject<boolean>;
  sleepingRef: MutableRefObject<boolean>;
}) {
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);

  const releaseWakeLock = useCallback(async () => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;
    if (sentinel?.release !== undefined)
      await sentinel.release().catch(() => undefined);
  }, []);

  const requestWakeLock = useCallback(async () => {
    if (
      wakeLockRef.current !== null ||
      document.visibilityState !== "visible" ||
      displayIdRef.current === null ||
      sleepingRef.current
    )
      return;
    const wakeLock = (
      navigator as Navigator & {
        wakeLock?: { request(kind: "screen"): Promise<WakeLockSentinelLike> };
      }
    ).wakeLock;
    if (wakeLock === undefined) return;
    try {
      const sentinel = await wakeLock.request("screen");
      if (sentinel?.release === undefined) return;
      if (
        !mountedRef.current ||
        document.visibilityState !== "visible" ||
        displayIdRef.current === null ||
        sleepingRef.current
      ) {
        await sentinel.release().catch(() => undefined);
      } else {
        wakeLockRef.current = sentinel;
      }
    } catch {
      wakeLockRef.current = null;
    }
  }, [displayIdRef, mountedRef, sleepingRef]);

  return { releaseWakeLock, requestWakeLock };
}
