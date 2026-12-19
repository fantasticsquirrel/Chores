import type { CalendarDisplayFeed } from "@family-manager/family-api/models/calendar";
import { useCallback, useEffect, useRef } from "react";

import { dueDisplayChimes } from "./displayChime";
import { isDisplaySleeping } from "./calendarDisplayModel";

type ChimePlayer = {
  volume: number;
  pause: () => void;
  play: () => void;
  remove: () => void;
  seekTo: (seconds: number) => Promise<void>;
};

type ExpoAudio = {
  createAudioPlayer: (source: number) => ChimePlayer;
  setAudioModeAsync: (mode: {
    allowsRecording: boolean;
    interruptionMode: "mixWithOthers";
    playsInSilentMode: boolean;
    shouldPlayInBackground: boolean;
  }) => Promise<void>;
  setIsAudioActiveAsync: (active: boolean) => Promise<void>;
};

// Static requires keep Metro's local-asset packaging while clean CI installs expo-audio.
const expoAudio = require("expo-audio") as ExpoAudio;
const chimeAsset =
  require("../../../../assets/calendar-display-chime.wav") as number;

function feedIsAuthorized(feed: CalendarDisplayFeed, now: Date): boolean {
  const current = now.getTime();
  return (
    current < Date.parse(feed.valid_until) &&
    current < Date.parse(feed.credential_expires_at) &&
    !isDisplaySleeping(feed.policy.sleep_schedule, now)
  );
}

export function useNativeDisplayChime({
  allowed,
  feed,
}: {
  allowed: boolean;
  feed: CalendarDisplayFeed;
}) {
  const playerRef = useRef<ChimePlayer | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const processedMinuteRef = useRef<number | null>(null);
  const playedRef = useRef(new Set<string>());
  const generationRef = useRef(0);
  const allowedRef = useRef(allowed);
  const feedRef = useRef(feed);
  allowedRef.current = allowed;
  feedRef.current = feed;

  const stop = useCallback(() => {
    generationRef.current += 1;
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = null;
    processedMinuteRef.current = null;
    playedRef.current.clear();
    const player = playerRef.current;
    playerRef.current = null;
    if (player !== null) {
      player.pause();
      player.remove();
    }
    void expoAudio.setIsAudioActiveAsync(false);
  }, []);

  useEffect(() => {
    if (!allowed) {
      stop();
      return;
    }
    const generation = ++generationRef.current;
    processedMinuteRef.current = Math.floor(Date.now() / 60_000);
    timerRef.current = setInterval(() => {
      const currentTime = new Date();
      const currentMinute = Math.floor(currentTime.getTime() / 60_000);
      if (processedMinuteRef.current === currentMinute) return;
      const currentFeed = feedRef.current;
      if (!allowedRef.current || !feedIsAuthorized(currentFeed, currentTime)) {
        stop();
        return;
      }
      const player = playerRef.current;
      if (player === null) return;
      processedMinuteRef.current = currentMinute;
      const due = dueDisplayChimes(
        currentFeed.items,
        currentFeed.timezone,
        currentTime,
      ).filter((key) => !playedRef.current.has(key));
      if (due.length === 0) return;
      due.forEach((key) => playedRef.current.add(key));
      void player
        .seekTo(0)
        .then(() => {
          if (
            generation === generationRef.current &&
            allowedRef.current &&
            playerRef.current === player
          )
            player.play();
        })
        .catch(() => undefined);
    }, 1_000);

    void (async () => {
      try {
        await expoAudio.setAudioModeAsync({
          allowsRecording: false,
          interruptionMode: "mixWithOthers",
          playsInSilentMode: false,
          shouldPlayInBackground: false,
        });
        if (generation !== generationRef.current || !allowedRef.current) return;
        await expoAudio.setIsAudioActiveAsync(true);
        if (generation !== generationRef.current || !allowedRef.current) {
          await expoAudio.setIsAudioActiveAsync(false);
          return;
        }
        const player = expoAudio.createAudioPlayer(chimeAsset);
        player.volume = 0.18;
        playerRef.current = player;
      } catch {
        if (generation === generationRef.current) stop();
      }
    })();

    return stop;
  }, [allowed, stop]);

  return { stop };
}
