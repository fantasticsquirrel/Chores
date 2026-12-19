import type { CalendarDisplayFeed } from "@family-manager/family-api";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWebDisplayChime } from "./useWebDisplayChime";

const feed: CalendarDisplayFeed = {
  generated_at: "2026-07-01T08:20:00Z",
  valid_until: "2026-07-01T08:35:00Z",
  credential_expires_at: "2026-08-01T00:00:00Z",
  household_date: "2026-07-01",
  timezone: "Europe/Berlin",
  preset: "today",
  policy_version: 1,
  policy: {
    preset: "today",
    orientation: "auto",
    font_scale: "normal",
    layers: ["events"],
    theme: "day",
    sleep_schedule: {
      enabled: false,
      start: "22:00",
      end: "06:00",
      timezone: "Europe/Berlin",
    },
    rotate_presets: [],
    chime: true,
  },
  items: [
    {
      id: "opaque-event",
      original_occurrence_key: "opaque-occurrence",
      start: "2026-07-01T10:30",
      end: "2026-07-01T11:00",
      all_day: false,
      safe_label: "Published plan",
      member_accents: [],
    },
  ],
};

const oscillatorStart = vi.fn();
const contextClose = vi.fn(async () => undefined);

class TestAudioContext {
  state: AudioContextState = "suspended";
  currentTime = 0;
  destination = {} as AudioDestinationNode;
  resume = vi.fn(async () => {
    this.state = "running";
  });
  close = contextClose;
  createOscillator() {
    return {
      type: "sine",
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      start: oscillatorStart,
      stop: vi.fn(),
    } as unknown as OscillatorNode;
  }
  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    } as unknown as GainNode;
  }
}

function Harness({
  allowed,
  value = feed,
}: {
  allowed: boolean;
  value?: CalendarDisplayFeed;
}) {
  const sound = useWebDisplayChime({
    allowed,
    feed: value,
    now: () => new Date(Date.now()),
  });
  return sound.permissionRequired ? (
    <button type="button" onClick={() => void sound.enable()}>
      Enable sound
    </button>
  ) : null;
}

describe("web paired-display chime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("waits for a gesture, chimes once at the timezone-correct minute, and deduplicates ticks", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T08:24:59Z"));
    vi.stubGlobal("AudioContext", TestAudioContext);
    const view = render(<Harness allowed />);

    fireEvent.click(screen.getByRole("button", { name: "Enable sound" }));
    await act(async () => Promise.resolve());
    expect(oscillatorStart).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTime(1_000));
    expect(oscillatorStart).toHaveBeenCalledTimes(1);
    view.rerender(
      <Harness
        allowed
        value={{
          ...feed,
          preset: "week",
          policy: { ...feed.policy, preset: "week" },
        }}
      />,
    );
    await act(async () => vi.advanceTimersByTime(30_000));
    expect(oscillatorStart).toHaveBeenCalledTimes(1);
  });

  it("does not replay the current minute and closes audio when authorization is unavailable", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T08:25:00Z"));
    vi.stubGlobal("AudioContext", TestAudioContext);
    const view = render(<Harness allowed />);
    fireEvent.click(screen.getByRole("button", { name: "Enable sound" }));
    await act(async () => Promise.resolve());
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(oscillatorStart).not.toHaveBeenCalled();

    view.rerender(<Harness allowed={false} />);
    expect(contextClose).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: "Enable sound" }),
    ).not.toBeInTheDocument();
  });

  it("closes audio while hidden and does not play a background trigger", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T08:24:59Z"));
    vi.stubGlobal("AudioContext", TestAudioContext);
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    render(<Harness allowed />);
    fireEvent.click(screen.getByRole("button", { name: "Enable sound" }));
    await act(async () => Promise.resolve());

    visibility = "hidden";
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(contextClose).toHaveBeenCalledTimes(1);
    expect(oscillatorStart).not.toHaveBeenCalled();
  });
});
