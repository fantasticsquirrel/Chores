import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecure.delete(key);
  }),
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecure.set(key, value);
  }),
}));
jest.mock("expo-keep-awake", () => ({ useKeepAwake: jest.fn() }));
jest.mock(
  "expo-audio",
  () => ({
    createAudioPlayer: jest.fn(() => ({
      volume: 0,
      pause: jest.fn(),
      play: jest.fn(),
      remove: jest.fn(),
      seekTo: jest.fn(async () => undefined),
    })),
    setAudioModeAsync: jest.fn(async () => undefined),
    setIsAudioActiveAsync: jest.fn(async () => undefined),
  }),
  { virtual: true },
);

import { apiClient, ApiClientError } from "../../api/client";
import { CalendarDisplayScreen } from "./CalendarDisplayScreen";

const monthFeed = {
  generated_at: "2026-12-18T09:30:00Z",
  valid_until: "2099-12-18T09:35:00Z",
  credential_expires_at: "2099-12-30T09:30:00Z",
  household_date: "2026-12-18",
  timezone: "Europe/Berlin",
  preset: "month" as const,
  policy_version: 3,
  policy: {
    preset: "month" as const,
    orientation: "auto" as const,
    font_scale: "normal" as const,
    layers: ["events" as const, "chore_counts" as const],
    theme: "day" as const,
    sleep_schedule: {
      enabled: false,
      start: "21:00",
      end: "07:00",
      timezone: "Europe/Berlin",
    },
    rotate_presets: ["today" as const, "week" as const],
    chime: false,
  },
  items: [
    {
      id: "safe-1",
      original_occurrence_key: "opaque",
      start: "2026-12-18T10:00",
      end: "2026-12-18T11:00",
      all_day: false,
      safe_label: "Library club",
      member_accents: ["#d99a76"],
    },
  ],
  chore_counts: [{ date: "2026-12-22", count: 4 }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

describe("signed-out native Calendar display", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    mockSecure.clear();
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: {
        getRandomValues: (bytes: Uint8Array) => {
          bytes.fill(7);
          return bytes;
        },
      },
    });
    jest.spyOn(apiClient, "clearCalendarDisplayCredential").mockResolvedValue();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("starts proof-of-possession pairing and shows only the short parent code", async () => {
    jest.spyOn(apiClient, "calendarDisplayPairStart").mockResolvedValue({
      pairing_id: "pair-secret",
      user_code: "ABCD1234",
      verification_path: "/calendar/displays/pair",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      poll_interval_seconds: 30,
    });
    jest
      .spyOn(apiClient, "calendarDisplayPairPoll")
      .mockResolvedValue({ status: "pending", poll_after_seconds: 30 });
    render(<CalendarDisplayScreen onExit={jest.fn()} />);

    fireEvent.press(
      await screen.findByRole("button", { name: "Show pairing code" }),
    );
    expect(await screen.findByText("ABCD1234")).toBeTruthy();
    expect(apiClient.calendarDisplayPairStart).toHaveBeenCalledWith(
      expect.objectContaining({
        device_name: "Kitchen display",
        capabilities: {
          orientations: ["portrait", "landscape"],
          wake_lock: true,
          fullscreen: true,
        },
      }),
    );
    await waitFor(() => expect([...mockSecure.values()][0]).toHaveLength(43));
    expect(screen.queryByText("pair-secret")).toBeNull();
  });

  it("loads a validated in-memory native PNG while preserving the short code", async () => {
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10]);
    png.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
    new DataView(png.buffer).setUint32(16, 205);
    new DataView(png.buffer).setUint32(20, 205);
    jest
      .spyOn(apiClient, "apiBaseUrl", "get")
      .mockReturnValue("https://family.example.test/chore-api");
    jest.spyOn(apiClient, "calendarDisplayPairStart").mockResolvedValue({
      pairing_id: "pair-secret",
      user_code: "ABCD1234",
      verification_path: "/calendar/displays/pair",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      poll_interval_seconds: 30,
    });
    jest
      .spyOn(apiClient, "calendarDisplayPairPoll")
      .mockResolvedValue({ status: "pending", poll_after_seconds: 30 });
    jest.spyOn(apiClient, "calendarDisplayPairQr").mockResolvedValue({
      bytes: png.buffer,
      content_type: "image/png",
      filename: null,
    });
    render(<CalendarDisplayScreen onExit={jest.fn()} />);

    fireEvent.press(
      await screen.findByRole("button", { name: "Show pairing code" }),
    );

    expect(
      await screen.findByLabelText("Scan to approve this display"),
    ).toBeTruthy();
    expect(screen.getByText("ABCD1234")).toBeTruthy();
    expect(apiClient.calendarDisplayPairQr).toHaveBeenCalledWith(
      {
        verification_origin:
          "https://family.example.test/chore/calendar/displays/pair",
      },
      expect.objectContaining({ display_transport: "native" }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Cancel pairing" }));
    await waitFor(() =>
      expect(
        screen.queryByLabelText("Scan to approve this display"),
      ).toBeNull(),
    );
  });

  it("does not reveal a QR that resolves after pairing was cancelled", async () => {
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10]);
    png.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
    new DataView(png.buffer).setUint32(16, 205);
    new DataView(png.buffer).setUint32(20, 205);
    jest
      .spyOn(apiClient, "apiBaseUrl", "get")
      .mockReturnValue("https://family.example.test/chore-api");
    jest.spyOn(apiClient, "calendarDisplayPairStart").mockResolvedValue({
      pairing_id: "pair-secret",
      user_code: "ABCD1234",
      verification_path: "/calendar/displays/pair",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      poll_interval_seconds: 30,
    });
    jest
      .spyOn(apiClient, "calendarDisplayPairPoll")
      .mockResolvedValue({ status: "pending", poll_after_seconds: 30 });
    let resolveQr!: (value: {
      bytes: ArrayBuffer;
      content_type: string;
      filename: null;
    }) => void;
    jest.spyOn(apiClient, "calendarDisplayPairQr").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveQr = resolve;
        }),
    );
    render(<CalendarDisplayScreen onExit={jest.fn()} />);

    fireEvent.press(
      await screen.findByRole("button", { name: "Show pairing code" }),
    );
    expect(await screen.findByText("ABCD1234")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Cancel pairing" }));
    await act(async () => {
      resolveQr({
        bytes: png.buffer,
        content_type: "image/png",
        filename: null,
      });
      await Promise.resolve();
    });

    expect(screen.queryByLabelText("Scan to approve this display")).toBeNull();
    expect(screen.queryByText("ABCD1234")).toBeNull();
  });

  it("removes the QR and short code when the pairing expires", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-19T10:00:00Z"));
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10]);
    png.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
    new DataView(png.buffer).setUint32(16, 205);
    new DataView(png.buffer).setUint32(20, 205);
    jest
      .spyOn(apiClient, "apiBaseUrl", "get")
      .mockReturnValue("https://family.example.test/chore-api");
    jest.spyOn(apiClient, "calendarDisplayPairStart").mockResolvedValue({
      pairing_id: "pair-secret",
      user_code: "ABCD1234",
      verification_path: "/calendar/displays/pair",
      expires_at: "2026-12-19T10:00:01Z",
      poll_interval_seconds: 30,
    });
    jest
      .spyOn(apiClient, "calendarDisplayPairPoll")
      .mockResolvedValue({ status: "pending", poll_after_seconds: 30 });
    jest.spyOn(apiClient, "calendarDisplayPairQr").mockResolvedValue({
      bytes: png.buffer,
      content_type: "image/png",
      filename: null,
    });
    render(<CalendarDisplayScreen onExit={jest.fn()} />);

    fireEvent.press(
      await screen.findByRole("button", { name: "Show pairing code" }),
    );
    expect(await screen.findByText("ABCD1234")).toBeTruthy();
    expect(
      await screen.findByLabelText("Scan to approve this display"),
    ).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(1_001);
      await Promise.resolve();
    });

    expect(
      await screen.findByText("Pairing code expired. Start again."),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Scan to approve this display")).toBeNull();
    expect(screen.queryByText("ABCD1234")).toBeNull();
  });

  it("renders the paired preset as a real full-screen month and recovers a bare 304 with a full request", async () => {
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    jest
      .spyOn(apiClient, "calendarDisplayFeed")
      .mockResolvedValueOnce({
        not_modified: true,
        etag: "old",
        policy_version: 3,
        credential_expires_at: "2099-12-30T09:30:00Z",
        refresh_after_seconds: 30,
      })
      .mockResolvedValueOnce({
        feed: monthFeed,
        etag: "new",
        refresh_after_seconds: 30,
        credential_expires_at: monthFeed.credential_expires_at,
      });

    render(<CalendarDisplayScreen onExit={jest.fn()} />);

    expect(await screen.findByLabelText("Month calendar")).toBeTruthy();
    expect(screen.getAllByLabelText(/Calendar day/)).toHaveLength(42);
    expect(screen.getByText("Library club")).toBeTruthy();
    expect(apiClient.calendarDisplayFeed).toHaveBeenNthCalledWith(
      2,
      {
        display_id: "display-1",
        if_none_match: undefined,
        known_policy_version: undefined,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("blanks and removes local pairing on a typed 403 denial without inspecting English text", async () => {
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    jest.spyOn(apiClient, "calendarDisplayFeed").mockRejectedValue(
      new ApiClientError(403, "unrelated copy", {
        error: { code: "forbidden" },
      }),
    );
    render(<CalendarDisplayScreen onExit={jest.fn()} />);

    expect(
      await screen.findByText(
        "This display is no longer paired. Ask a parent to pair it again.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Show pairing code" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        AsyncStorage.getItem("family-manager-calendar-display-id"),
      ).resolves.toBeNull(),
    );
    expect(screen.queryByLabelText("Month calendar")).toBeNull();
  });

  it("discards a late background response and performs a full revalidation after resume", async () => {
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    let changeAppState: ((state: AppStateStatus) => void) | undefined;
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_event, listener) => {
        changeAppState = listener;
        return { remove: jest.fn() };
      });
    let resolveFirst!: (value: {
      feed: typeof monthFeed;
      etag: string;
      refresh_after_seconds: number;
      credential_expires_at: string;
    }) => void;
    jest
      .spyOn(apiClient, "calendarDisplayFeed")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({
        feed: monthFeed,
        etag: "fresh",
        refresh_after_seconds: 30,
        credential_expires_at: monthFeed.credential_expires_at,
      });

    render(<CalendarDisplayScreen onExit={jest.fn()} />);
    await waitFor(() =>
      expect(apiClient.calendarDisplayFeed).toHaveBeenCalledTimes(1),
    );
    act(() => changeAppState?.("background"));
    await act(async () => {
      resolveFirst({
        feed: monthFeed,
        etag: "late",
        refresh_after_seconds: 30,
        credential_expires_at: monthFeed.credential_expires_at,
      });
      await Promise.resolve();
    });
    expect(screen.queryByLabelText("Month calendar")).toBeNull();

    act(() => changeAppState?.("active"));
    expect(await screen.findByLabelText("Month calendar")).toBeTruthy();
    expect(apiClient.calendarDisplayFeed).toHaveBeenLastCalledWith(
      {
        display_id: "display-1",
        if_none_match: undefined,
        known_policy_version: undefined,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("forces a fresh 200 before a matching 304 can reach valid_until", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T10:30:00Z"));
    jest.spyOn(Math, "random").mockReturnValue(0.5);
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    const expiringFeed = {
      ...monthFeed,
      generated_at: "2026-12-18T10:30:00Z",
      valid_until: "2026-12-18T10:31:30Z",
    };
    const refreshedFeed = {
      ...monthFeed,
      generated_at: "2026-12-18T10:31:00Z",
      valid_until: "2026-12-18T10:36:00Z",
    };
    jest
      .spyOn(apiClient, "calendarDisplayFeed")
      .mockResolvedValueOnce({
        feed: expiringFeed,
        etag: '"same"',
        refresh_after_seconds: 30,
        credential_expires_at: expiringFeed.credential_expires_at,
      })
      .mockResolvedValueOnce({
        not_modified: true,
        etag: '"same"',
        policy_version: expiringFeed.policy_version,
        credential_expires_at: expiringFeed.credential_expires_at,
        refresh_after_seconds: 30,
      })
      .mockResolvedValueOnce({
        feed: refreshedFeed,
        etag: '"same"',
        refresh_after_seconds: 30,
        credential_expires_at: refreshedFeed.credential_expires_at,
      });

    render(<CalendarDisplayScreen onExit={jest.fn()} />);
    expect(await screen.findByLabelText("Month calendar")).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(30_000);
      await Promise.resolve();
    });

    expect(apiClient.calendarDisplayFeed).toHaveBeenNthCalledWith(
      3,
      {
        display_id: "display-1",
        if_none_match: undefined,
        known_policy_version: undefined,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(
      screen.getByLabelText("Paired family calendar display"),
    ).toBeTruthy();
  });

  it("reauthorizes at household midnight through a privacy-safe bounded transition", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T22:59:59Z"));
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    const oldDay = {
      ...monthFeed,
      valid_until: "2026-12-18T23:00:00Z",
    };
    const newDay = {
      ...monthFeed,
      generated_at: "2026-12-18T23:00:00Z",
      valid_until: "2026-12-19T23:00:00Z",
      household_date: "2026-12-19",
      items: [
        {
          ...monthFeed.items[0],
          id: "fresh-day",
          safe_label: "Fresh synthetic plan",
          start: "2026-12-19T10:00",
          end: "2026-12-19T11:00",
        },
      ],
      chore_counts: [],
    };
    const midnight = deferred<{
      feed: typeof newDay;
      etag: string;
      refresh_after_seconds: number;
      credential_expires_at: string;
    }>();
    jest
      .spyOn(apiClient, "calendarDisplayFeed")
      .mockResolvedValueOnce({
        feed: oldDay,
        etag: "old-day",
        refresh_after_seconds: 600,
        credential_expires_at: oldDay.credential_expires_at,
      })
      .mockReturnValueOnce(midnight.promise);

    render(<CalendarDisplayScreen onExit={jest.fn()} />);
    expect(await screen.findByText("Library club")).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(1_000));

    expect(screen.getByLabelText("Calendar updating")).toBeTruthy();
    expect(screen.getByText("Updating calendar…")).toBeTruthy();
    expect(screen.getByText("Saturday, December 19")).toBeTruthy();
    expect(screen.queryByText("Library club")).toBeNull();
    expect(screen.queryByText("4 chores")).toBeNull();
    expect(apiClient.calendarDisplayFeed).toHaveBeenNthCalledWith(
      2,
      {
        display_id: "display-1",
        if_none_match: undefined,
        known_policy_version: undefined,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await act(async () => {
      midnight.resolve({
        feed: newDay,
        etag: "new-day",
        refresh_after_seconds: 600,
        credential_expires_at: newDay.credential_expires_at,
      });
      await Promise.resolve();
    });
    expect(screen.getByText("Fresh synthetic plan")).toBeTruthy();
    expect(screen.queryByText("Updating calendar…")).toBeNull();
  });

  it("leaves the midnight transition when the full refresh does not respond", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T22:59:59Z"));
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    const oldDay = {
      ...monthFeed,
      valid_until: "2026-12-18T23:00:00Z",
    };
    const late = deferred<{
      feed: typeof oldDay;
      etag: string;
      refresh_after_seconds: number;
      credential_expires_at: string;
    }>();
    jest
      .spyOn(apiClient, "calendarDisplayFeed")
      .mockResolvedValueOnce({
        feed: oldDay,
        etag: "old-day",
        refresh_after_seconds: 600,
        credential_expires_at: oldDay.credential_expires_at,
      })
      .mockReturnValueOnce(late.promise)
      .mockImplementation(() => new Promise(() => undefined));

    const view = render(<CalendarDisplayScreen onExit={jest.fn()} />);
    expect(await screen.findByText("Library club")).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(1_000));
    expect(screen.getByText("Updating calendar…")).toBeTruthy();

    await act(async () => jest.advanceTimersByTime(10_000));
    expect(screen.queryByText("Updating calendar…")).toBeNull();
    expect(screen.queryByText("Library club")).toBeNull();
    expect(
      jest.mocked(apiClient.calendarDisplayFeed).mock.calls[1]?.[1]?.signal
        ?.aborted,
    ).toBe(true);
    await act(async () => {
      late.resolve({
        feed: oldDay,
        etag: "late-old-day",
        refresh_after_seconds: 600,
        credential_expires_at: oldDay.credential_expires_at,
      });
      await Promise.resolve();
    });
    expect(screen.queryByText("Library club")).toBeNull();
    const callsBeforeUnmount = jest.mocked(apiClient.calendarDisplayFeed).mock
      .calls.length;
    view.unmount();
    act(() => jest.advanceTimersByTime(60_000));
    expect(apiClient.calendarDisplayFeed).toHaveBeenCalledTimes(
      callsBeforeUnmount,
    );
  });

  it("rejects an early old-day response at household midnight", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T22:59:59Z"));
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    const oldDay = {
      ...monthFeed,
      valid_until: "2026-12-18T23:00:00Z",
    };
    jest.spyOn(apiClient, "calendarDisplayFeed").mockResolvedValue({
      feed: oldDay,
      etag: "old-day",
      refresh_after_seconds: 600,
      credential_expires_at: oldDay.credential_expires_at,
    });

    render(<CalendarDisplayScreen onExit={jest.fn()} />);
    expect(await screen.findByText("Library club")).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(1_000);
      await Promise.resolve();
    });

    expect(
      screen.getByText("Display authorization expired. Reconnecting…"),
    ).toBeTruthy();
    expect(screen.queryByText("Library club")).toBeNull();
    expect(screen.queryByText("Updating calendar…")).toBeNull();
  });

  it("marks an offline feed stale at 90 seconds and clears it at five minutes", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T09:30:00Z"));
    await AsyncStorage.setItem(
      "family-manager-calendar-display-id",
      "display-1",
    );
    jest
      .spyOn(apiClient, "calendarDisplayFeed")
      .mockResolvedValueOnce({
        feed: monthFeed,
        etag: "fresh",
        refresh_after_seconds: 30,
        credential_expires_at: monthFeed.credential_expires_at,
      })
      .mockImplementation(() => new Promise(() => undefined));

    render(<CalendarDisplayScreen onExit={jest.fn()} />);
    expect(await screen.findByLabelText("Month calendar")).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(95_000);
      await Promise.resolve();
    });
    expect(screen.getByText(/Connection interrupted/)).toBeTruthy();

    act(() => jest.advanceTimersByTime(210_000));
    expect(screen.queryByLabelText("Month calendar")).toBeNull();
  });
});
