import type {
  CalendarDisplayFeed,
  CalendarDisplayPreset,
} from "@family-manager/family-api/models/calendar";
import { useKeepAwake } from "expo-keep-awake";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { CalendarDisplayLayouts } from "./CalendarDisplayLayouts";
import {
  availablePairedDisplayPresets,
  isDisplaySleeping,
  normalizeSafeFeedItems,
} from "./calendarDisplayModel";
import { displayPalette, displayStyles } from "./displayStyles";
import { useNativeDisplayChime } from "./useNativeDisplayChime";

const CONTROL_IDLE_MS = 8_000;
const PRESET_ROTATION_MS = 30_000;
const MANUAL_PRESET_IDLE_MS = 120_000;

function DisplayAwake() {
  useKeepAwake("paired-calendar-display");
  return null;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  controls: {
    alignItems: "center",
    backgroundColor: "#173c32e8",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "flex-end",
    padding: 10,
    zIndex: 2,
  },
  notice: {
    backgroundColor: "#fff3d6",
    color: "#6e4108",
    fontSize: 13,
    fontWeight: "800",
    padding: 8,
    textAlign: "center",
  },
  reveal: {
    height: 28,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 3,
  },
});

export function PairedCalendarDisplay({
  active,
  busy,
  feed,
  stale,
  onExit,
  onUnpair,
}: {
  active: boolean;
  busy: boolean;
  feed: CalendarDisplayFeed;
  stale: boolean;
  onExit: () => void;
  onUnpair: () => void;
}) {
  const [now, setNow] = useState(() => new Date());
  const [controlsVisible, setControlsVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [preset, setPreset] = useState<CalendarDisplayPreset>(feed.preset);
  const systemDark = useColorScheme() === "dark";
  const controlTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualPreset = useRef(false);
  const presetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const presetScope = useRef("");
  const rotationNotBefore = useRef(0);
  const availablePresets = useMemo(
    () => availablePairedDisplayPresets(feed),
    [feed],
  );
  const allowedPresetsKey = availablePresets.join(",");
  const allowedPresets = useMemo(
    () =>
      allowedPresetsKey
        .split(",")
        .filter((value): value is CalendarDisplayPreset => value.length > 0),
    [allowedPresetsKey],
  );
  const items = useMemo(() => normalizeSafeFeedItems(feed.items), [feed.items]);
  const sleeping = isDisplaySleeping(feed.policy.sleep_schedule, now);
  const displayChime = useNativeDisplayChime({
    allowed: active && !stale && !sleeping && feed.policy.chime,
    feed,
  });
  const palette = displayPalette(
    feed.policy.theme === "night" ? "night" : "day",
    feed.policy.theme === "auto" && systemDark,
  );

  function showControls() {
    setControlsVisible(true);
    if (controlTimer.current) clearTimeout(controlTimer.current);
    controlTimer.current = setTimeout(
      () => setControlsVisible(false),
      CONTROL_IDLE_MS,
    );
  }

  function choosePreset(value: CalendarDisplayPreset) {
    if (!allowedPresets.includes(value)) return;
    manualPreset.current = true;
    setPreset(value);
    if (presetTimer.current) clearTimeout(presetTimer.current);
    presetTimer.current = setTimeout(() => {
      manualPreset.current = false;
      rotationNotBefore.current = Date.now() + PRESET_ROTATION_MS;
      setPreset(feed.policy.preset);
    }, MANUAL_PRESET_IDLE_MS);
  }

  useEffect(() => {
    const scope = `${feed.policy_version}:${feed.household_date}:${allowedPresetsKey}`;
    if (presetScope.current === scope) return;
    presetScope.current = scope;
    manualPreset.current = false;
    rotationNotBefore.current = 0;
    if (presetTimer.current) clearTimeout(presetTimer.current);
    presetTimer.current = null;
    setPreset(feed.policy.preset);
  }, [
    allowedPresetsKey,
    feed.household_date,
    feed.policy.preset,
    feed.policy_version,
  ]);
  useEffect(() => {
    showControls();
    const clock = setInterval(() => setNow(new Date()), 30_000);
    void AccessibilityInfo.isReduceMotionEnabled().then(setReducedMotion);
    const reduceMotion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReducedMotion,
    );
    return () => {
      clearInterval(clock);
      if (controlTimer.current) clearTimeout(controlTimer.current);
      if (presetTimer.current) clearTimeout(presetTimer.current);
      reduceMotion.remove();
    };
    // The idle timer intentionally starts once for this mounted display surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (allowedPresets.length < 2 || sleeping || !active || reducedMotion)
      return;
    const rotation = setInterval(() => {
      if (manualPreset.current || Date.now() < rotationNotBefore.current)
        return;
      setPreset(
        (current) =>
          allowedPresets[
            (allowedPresets.indexOf(current) + 1) % allowedPresets.length
          ] ?? feed.policy.preset,
      );
    }, PRESET_ROTATION_MS);
    return () => clearInterval(rotation);
  }, [active, allowedPresets, feed.policy.preset, reducedMotion, sleeping]);

  return (
    <Pressable
      accessibilityLabel="Paired family calendar display"
      onPress={showControls}
      style={[styles.root, { backgroundColor: palette.background }]}
    >
      {active && !sleeping ? <DisplayAwake /> : null}
      {controlsVisible ? (
        <View style={styles.controls}>
          {allowedPresets.map((value) => (
            <ActionButton
              compact
              key={value}
              label={`${value[0]?.toUpperCase()}${value.slice(1)}`}
              onPress={() => {
                showControls();
                choosePreset(value);
              }}
              variant={preset === value ? "primary" : "secondary"}
            />
          ))}
          <ActionButton
            compact
            label="Sign in instead"
            onPress={() => {
              displayChime.stop();
              onExit();
            }}
            variant="secondary"
          />
          <ActionButton
            compact
            disabled={busy}
            label="Unpair this display"
            onPress={() => {
              displayChime.stop();
              onUnpair();
            }}
            variant="danger"
          />
        </View>
      ) : (
        <Pressable
          accessibilityLabel="Show display controls"
          onPress={showControls}
          style={styles.reveal}
        />
      )}
      {stale ? (
        <Text accessibilityRole="alert" style={styles.notice}>
          Connection interrupted · showing recently authorized plans
        </Text>
      ) : null}
      {sleeping ? (
        <View
          style={[
            displayStyles.asleep,
            { backgroundColor: palette.background },
          ]}
        >
          <Text style={[displayStyles.asleepTitle, { color: palette.text }]}>
            Display sleeping
          </Text>
          <Text style={[displayStyles.asleepCopy, { color: palette.muted }]}>
            Scheduled until {feed.policy.sleep_schedule.end}.
          </Text>
        </View>
      ) : (
        <CalendarDisplayLayouts
          anchorDate={feed.household_date}
          choreCounts={feed.chore_counts ?? []}
          fontScale={feed.policy.font_scale}
          items={items}
          now={now}
          orientation={feed.policy.orientation}
          preset={preset}
          reducedMotion={reducedMotion}
          rollingWeek
          theme={feed.policy.theme}
          timezone={feed.timezone}
        />
      )}
    </Pressable>
  );
}
