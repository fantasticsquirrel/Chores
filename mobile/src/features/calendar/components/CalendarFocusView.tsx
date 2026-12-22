import type {
  CalendarDisplayPreset,
  CalendarLayerItem,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";
import { useKeepAwake } from "expo-keep-awake";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { shellStyles } from "../../../styles/shell";
import { useTheme } from "../../../theme/ThemeContext";
import { CalendarDisplayLayouts } from "../display/CalendarDisplayLayouts";
import { normalizeAuthorizedItems } from "../display/calendarDisplayModel";
import type { DisplayPalette } from "../display/displayStyles";
import type {
  CalendarTimeFormat,
  CalendarWeekStart,
} from "../lib/calendarPresentation";

const CONTROL_IDLE_MS = 8_000;
const SNAP_IDLE_MS = 120_000;

function AwakeBoundary() {
  useKeepAwake("calendar-focus");
  return null;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  controls: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    zIndex: 2,
  },
  controlsGroup: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
  },
  personal: {
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  content: { flexGrow: 1 },
  loading: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    padding: 28,
  },
  loadingText: { fontFamily: "serif", fontSize: 22 },
  reveal: {
    height: 24,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 3,
  },
});

export function CalendarFocusView({
  active,
  anchor,
  layerItems,
  loading,
  occurrences,
  now,
  preset,
  timezone,
  visible,
  weekStart,
  onClose,
  onPresetChange,
  onSnapToToday,
  timeFormat,
}: {
  active: boolean;
  anchor: string;
  layerItems: CalendarLayerItem[];
  loading: boolean;
  occurrences: CalendarOccurrence[];
  now: Date;
  preset: CalendarDisplayPreset;
  timeFormat: CalendarTimeFormat;
  timezone: string;
  visible: boolean;
  weekStart: CalendarWeekStart;
  onClose: () => void;
  onPresetChange: (preset: CalendarDisplayPreset) => void;
  onSnapToToday: () => void;
}) {
  const { definition } = useTheme();
  const appColors = definition.colors;
  const focusPalette: DisplayPalette = {
    accent: appColors.chipText,
    background: appColors.background,
    border: appColors.borderStrong,
    current: appColors.primarySoft,
    muted: appColors.textMuted,
    surface: appColors.surface,
    text: appColors.text,
  };
  const [controlsVisible, setControlsVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const controlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const items = useMemo(
    () => normalizeAuthorizedItems(occurrences, layerItems),
    [layerItems, occurrences],
  );

  function clearIdleTimers() {
    if (controlsTimer.current) clearTimeout(controlsTimer.current);
    if (snapTimer.current) clearTimeout(snapTimer.current);
    controlsTimer.current = null;
    snapTimer.current = null;
  }

  function noteInteraction() {
    setControlsVisible(true);
    clearIdleTimers();
    controlsTimer.current = setTimeout(
      () => setControlsVisible(false),
      CONTROL_IDLE_MS,
    );
    snapTimer.current = setTimeout(() => {
      onPresetChange("today");
      onSnapToToday();
      setControlsVisible(false);
    }, SNAP_IDLE_MS);
  }

  useEffect(() => {
    if (!visible) {
      clearIdleTimers();
      return;
    }
    noteInteraction();
    void AccessibilityInfo.isReduceMotionEnabled().then(setReducedMotion);
    const reduceMotion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReducedMotion,
    );
    return () => {
      clearIdleTimers();
      reduceMotion.remove();
    };
    // These callbacks are stable screen setters; resetting timers is intentional when Focus reopens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  return (
    <Modal
      animationType={reducedMotion ? "none" : "fade"}
      onRequestClose={onClose}
      presentationStyle="fullScreen"
      visible={visible}
    >
      {visible && active ? <AwakeBoundary /> : null}
      <Pressable
        accessibilityLabel="Calendar focus display"
        onPress={noteInteraction}
        style={[styles.root, { backgroundColor: appColors.background }]}
      >
        {controlsVisible ? (
          <View
            style={[styles.controls, { backgroundColor: appColors.primarySoft }]}
          >
            <Text
              style={[styles.personal, { color: appColors.text }]}
            >
              Personal signed-in view
            </Text>
            <View style={styles.controlsGroup}>
              {(["today", "week", "month"] as const).map((value) => (
                <ActionButton
                  compact
                  key={value}
                  label={`${value[0]?.toUpperCase()}${value.slice(1)}`}
                  onPress={() => {
                    noteInteraction();
                    onPresetChange(value);
                  }}
                  variant={preset === value ? "primary" : "secondary"}
                />
              ))}
              <ActionButton
                compact
                label="Exit"
                onPress={onClose}
                variant="secondary"
              />
            </View>
          </View>
        ) : (
          <Pressable
            accessibilityLabel="Show display controls"
            onPress={noteInteraction}
            style={styles.reveal}
          />
        )}
        <ScrollView contentContainerStyle={styles.content}>
          {loading ? (
            <View style={styles.loading}>
              <Text style={[styles.loadingText, { color: appColors.textMuted }]}>
                Loading this calendar range…
              </Text>
            </View>
          ) : (
            <CalendarDisplayLayouts
              anchorDate={anchor}
              choreCounts={[]}
              fontScale="normal"
              items={items}
              now={now}
              orientation="auto"
              paletteOverride={focusPalette}
              preset={preset}
              reducedMotion={reducedMotion}
              theme="day"
              timeFormat={timeFormat}
              timezone={timezone}
              weekStart={weekStart}
            />
          )}
          <Text
            style={[
              shellStyles.mutedText,
              { paddingHorizontal: 18, paddingBottom: 10 },
            ]}
          >
            This temporary view uses your current authorized filters. Pair a
            display for a shared or unattended screen.
          </Text>
        </ScrollView>
      </Pressable>
    </Modal>
  );
}
