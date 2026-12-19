import type { CalendarDisplayPreset } from "@family-manager/family-api";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";

import { apiClient } from "../api";
import { DisplayBoundaryView } from "../features/calendar/display/DisplayBoundaryView";
import { DisplayViews } from "../features/calendar/display/DisplayViews";
import { availableDisplayPresets } from "../features/calendar/display/displayTime";
import type { CalendarDisplayClient } from "../features/calendar/display/types";
import { useCalendarDisplayClient } from "../features/calendar/display/useCalendarDisplayClient";
import { useWebDisplayChime } from "../features/calendar/display/useWebDisplayChime";
import "../features/calendar/display/display.css";
import "../features/calendar/display/displayLayouts.css";

export function CalendarDisplayPage({
  client = apiClient,
  now = () => new Date(),
}: {
  client?: CalendarDisplayClient;
  now?: () => Date;
}): ReactElement {
  const display = useCalendarDisplayClient({ client, now });
  const displayChime = useWebDisplayChime({
    allowed:
      display.feed?.policy.chime === true &&
      !display.stale &&
      !display.sleeping,
    feed: display.feed,
    now,
  });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [view, setView] = useState<CalendarDisplayPreset>("today");
  const [reducedMotion, setReducedMotion] = useState(false);
  const manualViewRef = useRef(false);
  const rotationNotBeforeRef = useRef(0);
  const displayScopeRef = useRef<string | null>(null);
  const controlsTimerRef = useRef<number | null>(null);
  const snapTimerRef = useRef<number | null>(null);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (controlsTimerRef.current !== null)
      window.clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = window.setTimeout(
      () => setControlsVisible(false),
      10_000,
    );
  }, []);

  useEffect(() => {
    if (display.displayId !== null) showControls();
    return () => {
      if (controlsTimerRef.current !== null)
        window.clearTimeout(controlsTimerRef.current);
      if (snapTimerRef.current !== null)
        window.clearTimeout(snapTimerRef.current);
    };
  }, [display.displayId, showControls]);

  const availableViews = useMemo(
    () => (display.feed ? availableDisplayPresets(display.feed) : []),
    [display.feed],
  );
  const allowedViewsKey = availableViews.join(",");
  const allowedViews = useMemo(
    () =>
      allowedViewsKey
        .split(",")
        .filter((value): value is CalendarDisplayPreset => value.length > 0),
    [allowedViewsKey],
  );
  const displayScope = display.feed
    ? [
        display.displayId,
        display.feed.policy_version,
        display.feed.household_date,
        allowedViewsKey,
      ].join(":")
    : null;
  const policyPreset = display.feed?.policy.preset;

  useEffect(() => {
    if (display.feed === null || displayScope === null) return;
    if (displayScopeRef.current === displayScope) return;
    displayScopeRef.current = displayScope;
    manualViewRef.current = false;
    rotationNotBeforeRef.current = 0;
    if (snapTimerRef.current !== null) {
      window.clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
    setView(display.feed.policy.preset);
  }, [display.feed, displayScope]);

  useEffect(() => {
    const query =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    if (query === null) return;
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (policyPreset === undefined || allowedViews.length < 2 || reducedMotion)
      return;
    const timer = window.setInterval(() => {
      if (manualViewRef.current || Date.now() < rotationNotBeforeRef.current)
        return;
      setView((current) => {
        const index = allowedViews.indexOf(current);
        return allowedViews[(index + 1) % allowedViews.length];
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [allowedViews, policyPreset, reducedMotion]);

  const chooseView = useCallback(
    (preset: CalendarDisplayPreset): void => {
      if (!allowedViews.includes(preset)) return;
      manualViewRef.current = true;
      setView(preset);
      if (snapTimerRef.current !== null)
        window.clearTimeout(snapTimerRef.current);
      snapTimerRef.current = window.setTimeout(() => {
        manualViewRef.current = false;
        rotationNotBeforeRef.current = Date.now() + 30_000;
        if (display.feed !== null) setView(display.feed.policy.preset);
      }, 120_000);
    },
    [allowedViews, display.feed],
  );

  useEffect(() => {
    const handleKeyboard = (event: KeyboardEvent) => {
      showControls();
      if (
        allowedViews.length < 2 ||
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
      )
        return;
      event.preventDefault();
      const currentIndex = Math.max(0, allowedViews.indexOf(view));
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const nextIndex =
        (currentIndex + direction + allowedViews.length) % allowedViews.length;
      chooseView(allowedViews[nextIndex]);
    };
    window.addEventListener("keydown", handleKeyboard);
    return () => window.removeEventListener("keydown", handleKeyboard);
  }, [allowedViews, chooseView, showControls, view]);

  if (display.sleeping && display.displayId !== null) {
    return (
      <main
        className="calendar-display calendar-display--sleeping"
        aria-label="Display sleeping"
        onPointerDown={showControls}
      >
        <DisplayControls
          visible={controlsVisible}
          views={[]}
          view={view}
          onChoose={chooseView}
          onHide={() => setControlsVisible(false)}
          soundPermissionRequired={false}
          onEnableSound={() => undefined}
          onUnpair={() => {
            displayChime.stop(false);
            display.unpair();
          }}
        />
      </main>
    );
  }

  if (display.boundaryTransition !== null) {
    return (
      <DisplayBoundaryView
        clock={display.clock}
        timezone={display.boundaryTransition.timezone}
      />
    );
  }

  if (display.feed === null && display.displayId !== null) {
    return (
      <main
        className="calendar-display calendar-display--blank"
        aria-busy="true"
      >
        <p role="status">Reconnecting securely…</p>
        {display.error ? <p role="alert">{display.error}</p> : null}
        <button
          type="button"
          onClick={() => {
            displayChime.stop(false);
            display.unpair();
          }}
        >
          Unpair display
        </button>
      </main>
    );
  }

  if (display.feed === null) {
    return (
      <PairingScreen
        deviceName={display.deviceName}
        pairing={display.pairing}
        qrUrl={display.qrUrl}
        busy={display.busy}
        error={display.error}
        onDeviceName={display.setDeviceName}
        onBegin={() => void display.beginPairing()}
        onCancel={display.cancelPairing}
      />
    );
  }

  const theme = display.feed.policy.theme;
  const orientation = display.feed.policy.orientation;
  const fontScale = display.feed.policy.font_scale;
  return (
    <main
      className={`calendar-display calendar-display--${theme} calendar-display--${orientation} calendar-display--${fontScale}`}
      onPointerDown={showControls}
    >
      <DisplayControls
        visible={controlsVisible}
        views={allowedViews}
        view={view}
        onChoose={chooseView}
        onHide={() => setControlsVisible(false)}
        soundPermissionRequired={displayChime.permissionRequired}
        onEnableSound={() => void displayChime.enable()}
        onUnpair={() => {
          displayChime.stop(false);
          display.unpair();
        }}
      />
      {display.stale ? (
        <p className="calendar-display__stale" role="status">
          Schedule may be out of date
        </p>
      ) : null}
      <DisplayViews
        feed={display.feed}
        preset={view}
        clock={display.clock}
        reducedMotion={reducedMotion}
      />
    </main>
  );
}

function PairingScreen({
  deviceName,
  pairing,
  qrUrl,
  busy,
  error,
  onDeviceName,
  onBegin,
  onCancel,
}: {
  deviceName: string;
  pairing: ReturnType<typeof useCalendarDisplayClient>["pairing"];
  qrUrl: string | null;
  busy: boolean;
  error: string | null;
  onDeviceName: (value: string) => void;
  onBegin: () => void;
  onCancel: () => void;
}): ReactElement {
  return (
    <main className="calendar-display-pairing">
      <section className="calendar-display-pairing__card">
        <p className="display-kicker">Family calendar</p>
        <h1>{pairing ? "Pair this display" : "A private family schedule"}</h1>
        {error ? (
          <p role="alert" className="calendar-display-pairing__error">
            {error}
          </p>
        ) : null}
        {pairing ? (
          <div className="calendar-display-pairing__active">
            <p>
              On a parent’s signed-in device, open Calendar display controls and
              enter:
            </p>
            <output
              className="calendar-display-pairing__code"
              aria-label="Pairing code"
            >
              {pairing.user_code}
            </output>
            {qrUrl ? <img src={qrUrl} alt="Open pairing page" /> : null}
            <p>Approval continues here automatically.</p>
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="calendar-display-pairing__start">
            <p>
              Pair a read-only screen with only the schedule details a parent
              approves.
            </p>
            <label>
              Display name
              <input
                value={deviceName}
                maxLength={60}
                autoComplete="off"
                onChange={(event) => onDeviceName(event.target.value)}
              />
            </label>
            <button
              type="button"
              disabled={busy || !deviceName.trim()}
              onClick={onBegin}
            >
              {busy ? "Starting…" : "Show pairing code"}
            </button>
          </div>
        )}
      </section>
    </main>
  );
}

function DisplayControls({
  visible,
  views,
  view,
  onChoose,
  onHide,
  soundPermissionRequired,
  onEnableSound,
  onUnpair,
}: {
  visible: boolean;
  views: CalendarDisplayPreset[];
  view: CalendarDisplayPreset;
  onChoose: (preset: CalendarDisplayPreset) => void;
  onHide: () => void;
  soundPermissionRequired: boolean;
  onEnableSound: () => void;
  onUnpair: () => void;
}): ReactElement | null {
  if (!visible) return null;
  return (
    <nav className="calendar-display__controls" aria-label="Display controls">
      {views.map((preset) => (
        <button
          type="button"
          key={preset}
          aria-pressed={view === preset}
          onClick={(event) => {
            event.stopPropagation();
            onChoose(preset);
          }}
        >
          {preset}
        </button>
      ))}
      <button type="button" onClick={onHide}>
        Hide controls
      </button>
      {soundPermissionRequired ? (
        <button
          type="button"
          className="calendar-display__sound"
          onClick={onEnableSound}
        >
          Enable sound
        </button>
      ) : null}
      {document.fullscreenEnabled ? (
        <button
          type="button"
          onClick={() => void document.documentElement.requestFullscreen?.()}
        >
          Fullscreen
        </button>
      ) : null}
      <button
        type="button"
        className="calendar-display__unpair"
        onClick={onUnpair}
      >
        Unpair display
      </button>
    </nav>
  );
}
