import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

jest.mock("expo-keep-awake", () => ({ useKeepAwake: jest.fn() }));
jest.mock(
  "expo-audio",
  () => ({
    createAudioPlayer: jest.fn(() => ({
      pause: jest.fn(),
      play: jest.fn(),
      remove: jest.fn(),
      seekTo: jest.fn(() => Promise.resolve()),
      volume: 1,
    })),
    setAudioModeAsync: jest.fn(() => Promise.resolve()),
    setIsAudioActiveAsync: jest.fn(() => Promise.resolve()),
  }),
  { virtual: true },
);

import type { CalendarDisplayFeed } from "@family-manager/family-api/models/calendar";

import { PairedCalendarDisplay } from "./PairedCalendarDisplay";

const expoAudio = jest.requireMock("expo-audio") as {
  createAudioPlayer: jest.Mock;
  setAudioModeAsync: jest.Mock;
  setIsAudioActiveAsync: jest.Mock;
};

jest
  .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
  .mockReturnValue(new Promise(() => undefined));

const feed: CalendarDisplayFeed = {
  generated_at: "2026-12-18T21:30:00Z",
  valid_until: "2099-12-18T21:35:00Z",
  credential_expires_at: "2099-12-30T21:30:00Z",
  household_date: "2026-12-18",
  timezone: "Europe/Berlin",
  preset: "today",
  policy_version: 1,
  items: [],
  policy: {
    preset: "today",
    orientation: "auto",
    font_scale: "normal",
    layers: ["events"],
    theme: "night",
    sleep_schedule: {
      enabled: false,
      start: "21:00",
      end: "07:00",
      timezone: "Europe/Berlin",
    },
    rotate_presets: [],
    chime: false,
  },
};

describe("PairedCalendarDisplay", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it("honors an overnight household sleep schedule and does not keep the device awake", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T22:30:00Z"));
    render(
      <PairedCalendarDisplay
        active
        busy={false}
        feed={{
          ...feed,
          policy: {
            ...feed.policy,
            chime: true,
            sleep_schedule: { ...feed.policy.sleep_schedule, enabled: true },
          },
        }}
        onExit={jest.fn()}
        onUnpair={jest.fn()}
        stale={false}
      />,
    );

    expect(screen.getByText("Display sleeping")).toBeTruthy();
    expect(screen.queryByLabelText("Today calendar")).toBeNull();
    expect(expoAudio.createAudioPlayer).not.toHaveBeenCalled();
  });

  it("hides idle chrome and restores exit and unpair controls after deliberate interaction", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T09:30:00Z"));
    render(
      <PairedCalendarDisplay
        active
        busy={false}
        feed={feed}
        onExit={jest.fn()}
        onUnpair={jest.fn()}
        stale={false}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Unpair this display" }),
    ).toBeTruthy();
    act(() => jest.advanceTimersByTime(8_001));
    expect(
      screen.queryByRole("button", { name: "Unpair this display" }),
    ).toBeNull();
    fireEvent.press(screen.getByLabelText("Show display controls"));
    expect(
      screen.getByRole("button", { name: "Sign in instead" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Unpair this display" }),
    ).toBeTruthy();
  });

  it("keeps a manual preset through same-policy refreshes and resets it after two idle minutes", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T09:30:00Z"));
    const rotating: CalendarDisplayFeed = {
      ...feed,
      preset: "month",
      policy: {
        ...feed.policy,
        preset: "month",
        rotate_presets: ["today"],
      },
    };
    const props = {
      active: true,
      busy: false,
      onExit: jest.fn(),
      onUnpair: jest.fn(),
      stale: false,
    };
    const { rerender } = render(
      <PairedCalendarDisplay {...props} feed={rotating} />,
    );

    fireEvent.press(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByLabelText("Today calendar")).toBeTruthy();
    rerender(
      <PairedCalendarDisplay
        {...props}
        feed={{ ...rotating, generated_at: "2026-12-18T21:31:00Z" }}
      />,
    );
    act(() => jest.advanceTimersByTime(119_999));
    expect(screen.getByLabelText("Today calendar")).toBeTruthy();
    act(() => jest.advanceTimersByTime(1));
    expect(screen.getByLabelText("Month calendar")).toBeTruthy();
  });

  it("plays one foreground chime at five minutes in the feed timezone and deduplicates refreshes", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T09:24:59Z"));
    const chiming: CalendarDisplayFeed = {
      ...feed,
      policy: { ...feed.policy, chime: true },
      items: [
        {
          id: "opaque-event",
          original_occurrence_key: "opaque-occurrence",
          start: "2026-12-18T10:30",
          end: "2026-12-18T11:00",
          all_day: false,
          safe_label: "Published plan",
          member_accents: [],
        },
      ],
    };
    const props = {
      active: true,
      busy: false,
      onExit: jest.fn(),
      onUnpair: jest.fn(),
      stale: false,
    };
    const view = render(<PairedCalendarDisplay {...props} feed={chiming} />);
    await act(async () => Promise.resolve());
    const player = expoAudio.createAudioPlayer.mock.results[0]?.value as {
      play: jest.Mock;
      volume: number;
    };
    expect(player.volume).toBe(0.18);
    expect(player.play).not.toHaveBeenCalled();

    await act(async () => jest.advanceTimersByTime(1_000));
    expect(player.play).toHaveBeenCalledTimes(1);
    view.rerender(
      <PairedCalendarDisplay
        {...props}
        feed={{ ...chiming, generated_at: "2026-12-18T09:25:10Z" }}
      />,
    );
    await act(async () => jest.advanceTimersByTime(30_000));
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(expoAudio.setAudioModeAsync).toHaveBeenCalledWith({
      allowsRecording: false,
      interruptionMode: "mixWithOthers",
      playsInSilentMode: false,
      shouldPlayInBackground: false,
    });
  });

  it("stops sound immediately on unpair and never starts it when policy is off", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T09:24:00Z"));
    const onUnpair = jest.fn();
    const view = render(
      <PairedCalendarDisplay
        active
        busy={false}
        feed={{ ...feed, policy: { ...feed.policy, chime: true } }}
        onExit={jest.fn()}
        onUnpair={onUnpair}
        stale={false}
      />,
    );
    await act(async () => Promise.resolve());
    const player = expoAudio.createAudioPlayer.mock.results[0]?.value as {
      pause: jest.Mock;
      remove: jest.Mock;
    };
    fireEvent.press(
      screen.getByRole("button", { name: "Unpair this display" }),
    );
    expect(onUnpair).toHaveBeenCalledTimes(1);
    expect(player.pause).toHaveBeenCalledTimes(1);
    expect(player.remove).toHaveBeenCalledTimes(1);

    view.unmount();
    jest.clearAllMocks();
    render(
      <PairedCalendarDisplay
        active
        busy={false}
        feed={feed}
        onExit={jest.fn()}
        onUnpair={jest.fn()}
        stale={false}
      />,
    );
    await act(async () => Promise.resolve());
    expect(expoAudio.createAudioPlayer).not.toHaveBeenCalled();
  });

  it("does not replay the trigger minute after a stale or background resume", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T09:25:00Z"));
    const chiming = {
      ...feed,
      policy: { ...feed.policy, chime: true },
      items: [
        {
          id: "resume-event",
          original_occurrence_key: "resume-occurrence",
          start: "2026-12-18T10:30",
          end: "2026-12-18T11:00",
          all_day: false,
          safe_label: "Published plan",
          member_accents: [],
        },
      ],
    } satisfies CalendarDisplayFeed;
    const props = {
      busy: false,
      feed: chiming,
      onExit: jest.fn(),
      onUnpair: jest.fn(),
    };
    const view = render(
      <PairedCalendarDisplay {...props} active={false} stale />,
    );
    await act(async () => Promise.resolve());
    expect(expoAudio.createAudioPlayer).not.toHaveBeenCalled();

    view.rerender(<PairedCalendarDisplay {...props} active stale={false} />);
    await act(async () => Promise.resolve());
    const player = expoAudio.createAudioPlayer.mock.results[0]?.value as {
      play: jest.Mock;
    };
    await act(async () => jest.advanceTimersByTime(30_000));
    expect(player.play).not.toHaveBeenCalled();
  });
});
