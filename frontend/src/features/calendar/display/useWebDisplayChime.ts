import type { CalendarDisplayFeed } from "@family-manager/family-api";
import { useCallback, useEffect, useRef, useState } from "react";

import { dueDisplayChimes } from "./displayChime";
import { isDisplaySleeping } from "./displayTime";

function audioSupported(): boolean {
  return typeof globalThis.AudioContext === "function";
}

function feedIsAuthorized(
  feed: CalendarDisplayFeed | null,
  now: Date,
): feed is CalendarDisplayFeed {
  if (feed === null) return false;
  const current = now.getTime();
  return (
    current < Date.parse(feed.valid_until) &&
    current < Date.parse(feed.credential_expires_at) &&
    !isDisplaySleeping(feed.policy, now)
  );
}

function playTone(context: AudioContext): void {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const start = context.currentTime;
  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(523.25, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.025, start + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + 0.3);
}

export function useWebDisplayChime({
  allowed,
  feed,
  now,
}: {
  allowed: boolean;
  feed: CalendarDisplayFeed | null;
  now: () => Date;
}) {
  const [enabled, setEnabled] = useState(false);
  const [permissionRequired, setPermissionRequired] = useState(
    () => allowed && audioSupported(),
  );
  const contextRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<number | null>(null);
  const processedMinuteRef = useRef<number | null>(null);
  const playedRef = useRef(new Set<string>());
  const allowedRef = useRef(allowed);
  const feedRef = useRef(feed);
  const nowRef = useRef(now);
  allowedRef.current = allowed;
  feedRef.current = feed;
  nowRef.current = now;

  const stop = useCallback((offerPermission = true, updateState = true) => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    processedMinuteRef.current = null;
    playedRef.current.clear();
    const context = contextRef.current;
    contextRef.current = null;
    if (context !== null && context.state !== "closed") void context.close();
    if (updateState) setEnabled(false);
    if (updateState && offerPermission) {
      setPermissionRequired(
        allowedRef.current &&
          document.visibilityState === "visible" &&
          audioSupported(),
      );
    }
  }, []);

  const enable = useCallback(async () => {
    const currentFeed = feedRef.current;
    const currentTime = nowRef.current();
    if (
      !allowedRef.current ||
      currentFeed === null ||
      document.visibilityState !== "visible" ||
      !audioSupported() ||
      !feedIsAuthorized(currentFeed, currentTime)
    )
      return;
    const context = new AudioContext();
    try {
      await context.resume();
    } catch {
      void context.close();
      return;
    }
    if (
      !allowedRef.current ||
      document.visibilityState !== "visible" ||
      context.state !== "running"
    ) {
      void context.close();
      return;
    }
    contextRef.current = context;
    processedMinuteRef.current = Math.floor(currentTime.getTime() / 60_000);
    setEnabled(true);
    setPermissionRequired(false);
  }, []);

  useEffect(() => {
    if (!allowed) {
      stop(false);
      setPermissionRequired(false);
    } else if (!enabled) {
      setPermissionRequired(
        document.visibilityState === "visible" && audioSupported(),
      );
    }
  }, [allowed, enabled, stop]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") stop(false);
      else if (allowedRef.current && audioSupported())
        setPermissionRequired(true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [stop]);

  useEffect(() => {
    if (!enabled) return;
    timerRef.current = window.setInterval(() => {
      const currentTime = nowRef.current();
      const currentMinute = Math.floor(currentTime.getTime() / 60_000);
      if (processedMinuteRef.current === currentMinute) return;
      const currentFeed = feedRef.current;
      if (
        !allowedRef.current ||
        document.visibilityState !== "visible" ||
        !feedIsAuthorized(currentFeed, currentTime)
      ) {
        stop(false);
        return;
      }
      const context = contextRef.current;
      if (context === null || context.state !== "running") {
        stop(true);
        return;
      }
      processedMinuteRef.current = currentMinute;
      const due = dueDisplayChimes(
        currentFeed.items,
        currentFeed.timezone,
        currentTime,
      ).filter((key) => !playedRef.current.has(key));
      if (due.length === 0) return;
      due.forEach((key) => playedRef.current.add(key));
      playTone(context);
    }, 1_000);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [enabled, stop]);

  useEffect(() => () => stop(false, false), [stop]);

  return { enable, permissionRequired, stop };
}
