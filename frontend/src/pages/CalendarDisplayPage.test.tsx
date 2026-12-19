import type {
  CalendarDisplayFeed,
  CalendarDisplayFeedResponse,
  CalendarDisplayNotModified,
  CalendarDisplayPairPollResponse,
} from "@family-manager/family-api";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";

import { ApiClientError } from "../api";
import type { CalendarDisplayClient } from "../features/calendar/display/types";
import { CalendarDisplayPage } from "./CalendarDisplayPage";

const DISPLAY_ID_STORAGE = "family-manager.calendar-display-id";

function policy(
  preset: CalendarDisplayFeed["policy"]["preset"],
  overrides: Partial<CalendarDisplayFeed["policy"]> = {},
): CalendarDisplayFeed["policy"] {
  return {
    preset,
    orientation: "auto",
    font_scale: "normal",
    layers: ["events", "chore_counts"],
    theme: "day",
    sleep_schedule: {
      enabled: false,
      start: "22:00",
      end: "06:00",
      timezone: "UTC",
    },
    rotate_presets: [],
    chime: false,
    ...overrides,
  };
}

function feed(
  preset: CalendarDisplayFeed["preset"],
  overrides: Partial<CalendarDisplayFeed> = {},
): CalendarDisplayFeed {
  return {
    generated_at: "2026-12-18T10:30:00Z",
    valid_until: "2026-12-19T10:35:00Z",
    credential_expires_at: "2027-01-18T10:30:00Z",
    household_date: "2026-12-18",
    timezone: "UTC",
    preset,
    policy: policy(preset),
    policy_version: 4,
    items: [
      {
        id: "overnight",
        original_occurrence_key: "overnight-key",
        start: "2026-12-17T23:00",
        end: "2026-12-18T01:00",
        all_day: false,
        safe_label: "Overnight plan",
        member_accents: ["#637c68"],
      },
      {
        id: "now",
        original_occurrence_key: "now-key",
        start: "2026-12-18T10:00",
        end: "2026-12-18T11:00",
        all_day: false,
        safe_label: "Current plan",
        member_accents: ["#df7158"],
      },
      {
        id: "next",
        original_occurrence_key: "next-key",
        start: "2026-12-18T12:00",
        end: "2026-12-18T13:00",
        all_day: false,
        safe_label: "Next plan",
        member_accents: [],
      },
      {
        id: "multi-day",
        original_occurrence_key: "multi-key",
        start: "2026-12-18",
        end: "2026-12-20",
        all_day: true,
        safe_label: "Two day plan",
        member_accents: ["#7a8dbb"],
      },
    ],
    chore_counts: [{ date: "2026-12-20", count: 3 }],
    ...overrides,
  };
}

function response(
  value: CalendarDisplayFeed,
  overrides: Partial<CalendarDisplayFeedResponse> = {},
): CalendarDisplayFeedResponse {
  return {
    feed: value,
    etag: '"display-etag"',
    refresh_after_seconds: 600,
    credential_expires_at: value.credential_expires_at,
    ...overrides,
  };
}

function client(
  feedResult:
    | CalendarDisplayFeedResponse
    | CalendarDisplayNotModified
    | Promise<
        CalendarDisplayFeedResponse | CalendarDisplayNotModified
      > = response(feed("today")),
): CalendarDisplayClient {
  return {
    calendarDisplayPairStart: vi.fn(),
    calendarDisplayPairPoll: vi.fn(
      () => new Promise<CalendarDisplayPairPollResponse>(() => undefined),
    ),
    calendarDisplayPairExchange: vi.fn(),
    calendarDisplayPairQr: vi.fn(),
    calendarDisplayFeed: vi.fn(() => Promise.resolve(feedResult)),
    calendarDisplayUnpair: vi.fn(() => Promise.resolve()),
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

describe("signed-out Calendar display", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, "wakeLock");
  });

  it("pairs with proof of possession and displays the non-secret QR as an image", async () => {
    const api = client();
    vi.mocked(api.calendarDisplayPairStart).mockResolvedValue({
      pairing_id: "pair-secret-context",
      user_code: "ABCD1234",
      verification_path: "/calendar/displays/pair",
      expires_at: "2026-12-18T20:05:00Z",
      poll_interval_seconds: 30,
    });
    vi.mocked(api.calendarDisplayPairQr).mockResolvedValue({
      bytes: new TextEncoder().encode("<svg></svg>").buffer,
      content_type: "image/svg+xml",
      filename: null,
    });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:pairing-qr"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    render(<CalendarDisplayPage client={api} />);
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Kitchen screen" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Show pairing code" }));

    expect(await screen.findByText("ABCD1234")).toBeVisible();
    expect(
      await screen.findByRole("img", { name: "Open pairing page" }),
    ).toHaveAttribute("src", "blob:pairing-qr");
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(api.calendarDisplayPairStart).toHaveBeenCalledWith(
      expect.objectContaining({
        device_name: "Kitchen screen",
        device_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(api.calendarDisplayPairQr).toHaveBeenCalledWith(
      {
        verification_origin:
          "http://127.0.0.1:18501/chore/calendar/displays/pair",
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(document.body.textContent).not.toContain("pair-secret-context");
  });

  it.each([
    ["today", "Current plan"],
    ["week", "Seven day schedule"],
    ["month", "Month grid"],
  ] as const)("renders the distinct %s preset", async (preset, landmark) => {
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const api = client(response(feed(preset)));

    render(
      <CalendarDisplayPage
        client={api}
        now={() => new Date("2026-12-18T10:30:00Z")}
      />,
    );
    expect(await screen.findByLabelText(landmark)).toBeVisible();
    if (preset === "today") {
      expect(screen.getByText("Now · Current plan")).toBeVisible();
      expect(
        screen.getByText("Next · 12:00 pm–1:00 pm · Next plan"),
      ).toBeVisible();
      expect(screen.queryByText("Overnight plan")).not.toBeInTheDocument();
      expect(screen.getByText("Friday")).toBeVisible();
      expect(screen.getByText("December 18, 2026")).toBeVisible();
      expect(screen.getByText("10:00 am–11:00 am")).toBeVisible();
    } else if (preset === "week") {
      expect(screen.getAllByTestId("display-week-day")).toHaveLength(7);
      expect(
        screen.getByLabelText("Saturday, December 19").textContent,
      ).toContain("Two day plan");
      expect(
        screen.getByLabelText("Sunday, December 20").textContent,
      ).toContain("3 chores");
    } else {
      expect(screen.getAllByTestId("display-month-cell")).toHaveLength(42);
      expect(
        screen.getAllByTestId("display-month-cell")[0],
      ).toBeEmptyDOMElement();
      expect(screen.getByText("4 plans")).toBeVisible();
    }
  });

  it("blanks while hidden and performs a full revalidation before redisplay", async () => {
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    const firstLock = { release: vi.fn(() => Promise.resolve()) };
    const secondLock = { release: vi.fn(() => Promise.resolve()) };
    const requestWake = vi
      .fn()
      .mockResolvedValueOnce(firstLock)
      .mockResolvedValueOnce(secondLock);
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: { request: requestWake },
    });
    const api = client(response(feed("today")));
    render(
      <CalendarDisplayPage
        client={api}
        now={() => new Date("2026-12-18T10:30:00Z")}
      />,
    );
    expect(await screen.findByText("Current plan")).toBeVisible();
    await waitFor(() => expect(requestWake).toHaveBeenCalledTimes(1));
    visibility = "hidden";
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByText("Reconnecting securely…")).toBeVisible();
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();
    await waitFor(() => expect(firstLock.release).toHaveBeenCalledTimes(1));
    visibility = "visible";
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByText("Current plan")).toBeVisible();
    expect(api.calendarDisplayFeed).toHaveBeenLastCalledWith(
      { display_id: "display-1" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await waitFor(() => expect(requestWake).toHaveBeenCalledTimes(2));
  });

  it("clears locally before unpair completes and ignores a late feed", async () => {
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const lateFeed = deferred<CalendarDisplayFeedResponse>();
    const unpairing = deferred<void>();
    const api = client(response(feed("today")));
    vi.mocked(api.calendarDisplayFeed)
      .mockResolvedValueOnce(response(feed("today")))
      .mockReturnValueOnce(lateFeed.promise);
    vi.mocked(api.calendarDisplayUnpair).mockReturnValue(unpairing.promise);
    render(
      <CalendarDisplayPage
        client={api}
        now={() => new Date("2026-12-18T10:30:00Z")}
      />,
    );
    expect(await screen.findByText("Current plan")).toBeVisible();
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    await waitFor(() =>
      expect(api.calendarDisplayFeed).toHaveBeenCalledTimes(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "Unpair display" }));

    expect(
      await screen.findByRole("heading", {
        name: "A private family schedule",
      }),
    ).toBeVisible();
    expect(localStorage.getItem(DISPLAY_ID_STORAGE)).toBeNull();
    lateFeed.resolve(response(feed("today")));
    unpairing.resolve();
    await act(async () => Promise.resolve());
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();
  });

  it("ignores a pairing approval that arrives after cancellation", async () => {
    const approval = deferred<{
      status: "approved";
      exchange_token: string;
      expires_at: string;
    }>();
    const api = client();
    vi.mocked(api.calendarDisplayPairStart).mockResolvedValue({
      pairing_id: "pair-1",
      user_code: "PAIR1234",
      verification_path: "/calendar/displays/pair",
      expires_at: "2026-12-19T10:35:00Z",
      poll_interval_seconds: 30,
    });
    vi.mocked(api.calendarDisplayPairPoll).mockReturnValue(approval.promise);

    render(<CalendarDisplayPage client={api} />);
    fireEvent.click(screen.getByRole("button", { name: "Show pairing code" }));
    expect(await screen.findByText("PAIR1234")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    approval.resolve({
      status: "approved",
      exchange_token: "late-exchange",
      expires_at: "2026-12-19T10:35:00Z",
    });
    await act(async () => Promise.resolve());
    expect(api.calendarDisplayPairExchange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { name: "A private family schedule" }),
    ).toBeVisible();
  });

  it("keeps only one active feed request through StrictMode remounting", async () => {
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const first = deferred<CalendarDisplayFeedResponse>();
    const second = deferred<CalendarDisplayFeedResponse>();
    const api = client();
    vi.mocked(api.calendarDisplayFeed)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    render(
      <StrictMode>
        <CalendarDisplayPage
          client={api}
          now={() => new Date("2026-12-18T10:30:00Z")}
        />
      </StrictMode>,
    );
    await waitFor(() =>
      expect(api.calendarDisplayFeed).toHaveBeenCalledTimes(2),
    );
    expect(
      vi.mocked(api.calendarDisplayFeed).mock.calls[0][1]?.signal?.aborted,
    ).toBe(true);
    expect(
      vi.mocked(api.calendarDisplayFeed).mock.calls[1][1]?.signal?.aborted,
    ).toBe(false);
    second.resolve(response(feed("today")));
    expect(await screen.findByText("Current plan")).toBeVisible();
    first.resolve(response(feed("today")));
    await act(async () => Promise.resolve());
    expect(api.calendarDisplayFeed).toHaveBeenCalledTimes(2);
  });

  it("resets pairing on a typed authorization failure without matching error text", async () => {
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const api = client(
      Promise.reject(
        new ApiClientError(403, "Access changed.", {
          error: { code: "forbidden", message: "Access changed." },
        }),
      ),
    );
    render(<CalendarDisplayPage client={api} />);

    expect(
      await screen.findByRole("heading", {
        name: "A private family schedule",
      }),
    ).toBeVisible();
    expect(localStorage.getItem(DISPLAY_ID_STORAGE)).toBeNull();
  });

  it("does not authorize or paint a bare 304 without a current feed", async () => {
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const api = client({
      not_modified: true,
      etag: '"orphan"',
      policy_version: 4,
      credential_expires_at: "2027-01-18T10:30:00Z",
      refresh_after_seconds: 30,
    });

    render(<CalendarDisplayPage client={api} />);

    expect(await screen.findByText("Reconnecting securely…")).toBeVisible();
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();
  });

  it("requests a fresh 200 before an unchanged feed reaches valid_until", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:30:00Z"));
    vi.spyOn(Math, "random").mockReturnValue(0);
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const initial = feed("today", {
      valid_until: "2026-12-18T10:31:30Z",
    });
    const refreshed = feed("today", {
      generated_at: "2026-12-18T10:31:00Z",
      valid_until: "2026-12-18T10:36:00Z",
    });
    const api = client();
    vi.mocked(api.calendarDisplayFeed)
      .mockResolvedValueOnce(response(initial, { refresh_after_seconds: 30 }))
      .mockResolvedValueOnce({
        not_modified: true,
        etag: '"display-etag"',
        policy_version: 4,
        credential_expires_at: initial.credential_expires_at,
        refresh_after_seconds: 30,
      })
      .mockResolvedValueOnce(
        response(refreshed, { refresh_after_seconds: 30 }),
      );

    render(<CalendarDisplayPage client={api} />);
    await act(async () => Promise.resolve());
    expect(screen.getByText("Current plan")).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(screen.getByText("Current plan")).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });

    expect(api.calendarDisplayFeed).toHaveBeenNthCalledWith(
      3,
      { display_id: "display-1" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByText("Current plan")).toBeVisible();
  });

  it("reauthorizes exactly at household midnight without exposing the old day", async () => {
    vi.useFakeTimers();
    let currentTime = new Date("2026-12-18T23:59:50Z");
    vi.setSystemTime(currentTime);
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const oldDay = feed("today", {
      valid_until: "2026-12-19T00:00:00Z",
      items: [
        {
          id: "old-day",
          original_occurrence_key: "old-day-key",
          start: "2026-12-18T23:00",
          end: "2026-12-19T01:00",
          all_day: false,
          safe_label: "Old private plan",
          member_accents: [],
        },
      ],
      chore_counts: [{ date: "2026-12-18", count: 8 }],
    });
    const newDay = feed("today", {
      generated_at: "2026-12-19T00:00:00Z",
      valid_until: "2026-12-20T00:00:00Z",
      household_date: "2026-12-19",
      items: [
        {
          id: "new-day",
          original_occurrence_key: "new-day-key",
          start: "2026-12-19T09:00",
          end: "2026-12-19T10:00",
          all_day: false,
          safe_label: "Fresh synthetic plan",
          member_accents: [],
        },
      ],
      chore_counts: [],
    });
    const midnight = deferred<CalendarDisplayFeedResponse>();
    const api = client();
    vi.mocked(api.calendarDisplayFeed)
      .mockResolvedValueOnce(response(oldDay, { refresh_after_seconds: 600 }))
      .mockReturnValueOnce(midnight.promise);

    render(<CalendarDisplayPage client={api} now={() => currentTime} />);
    await act(async () => Promise.resolve());
    expect(screen.getByText("Old private plan")).toBeVisible();

    currentTime = new Date("2026-12-18T23:59:59.999Z");
    await act(async () => vi.advanceTimersByTime(9_999));
    expect(screen.getByText("Old private plan")).toBeVisible();

    currentTime = new Date("2026-12-19T00:00:00Z");
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.getByLabelText("Calendar updating")).toBeVisible();
    expect(screen.getByText("Updating calendar…")).toBeVisible();
    expect(screen.getByText("Saturday, December 19")).toBeVisible();
    expect(screen.queryByText("Old private plan")).not.toBeInTheDocument();
    expect(screen.queryByText("8 chores")).not.toBeInTheDocument();
    expect(api.calendarDisplayFeed).toHaveBeenNthCalledWith(
      2,
      { display_id: "display-1" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    midnight.resolve(response(newDay, { refresh_after_seconds: 600 }));
    await act(async () => Promise.resolve());
    expect(screen.getByText("Fresh synthetic plan")).toBeVisible();
    expect(screen.queryByText("Updating calendar…")).not.toBeInTheDocument();
  });

  it("bounds a no-response midnight refresh and ignores its late old-day reply", async () => {
    vi.useFakeTimers();
    let currentTime = new Date("2026-12-18T23:59:59Z");
    vi.setSystemTime(currentTime);
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const oldDay = feed("today", {
      valid_until: "2026-12-19T00:00:00Z",
    });
    const late = deferred<CalendarDisplayFeedResponse>();
    const api = client();
    vi.mocked(api.calendarDisplayFeed)
      .mockResolvedValueOnce(response(oldDay, { refresh_after_seconds: 600 }))
      .mockReturnValueOnce(late.promise)
      .mockImplementation(() => new Promise(() => undefined));

    const view = render(
      <CalendarDisplayPage client={api} now={() => currentTime} />,
    );
    await act(async () => Promise.resolve());
    currentTime = new Date("2026-12-19T00:00:00Z");
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(screen.getByText("Updating calendar…")).toBeVisible();

    currentTime = new Date("2026-12-19T00:00:10Z");
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Reconnecting securely…")).toBeVisible();
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();
    expect(
      vi.mocked(api.calendarDisplayFeed).mock.calls[1][1]?.signal?.aborted,
    ).toBe(true);

    late.resolve(response(oldDay));
    await act(async () => Promise.resolve());
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects an early old-day response at the midnight hard cutoff", async () => {
    vi.useFakeTimers();
    let currentTime = new Date("2026-12-18T23:59:59Z");
    vi.setSystemTime(currentTime);
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const oldDay = feed("today", {
      valid_until: "2026-12-19T00:00:00Z",
    });
    const api = client();
    vi.mocked(api.calendarDisplayFeed)
      .mockResolvedValueOnce(response(oldDay, { refresh_after_seconds: 600 }))
      .mockResolvedValueOnce(response(oldDay, { refresh_after_seconds: 600 }));

    render(<CalendarDisplayPage client={api} now={() => currentTime} />);
    await act(async () => Promise.resolve());
    currentTime = new Date("2026-12-19T00:00:00Z");
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await Promise.resolve();
    });

    expect(screen.getByText("Reconnecting securely…")).toBeVisible();
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();
    expect(screen.queryByText("Updating calendar…")).not.toBeInTheDocument();
  });

  it("uses an explicit short-height Week capacity with truthful overflow", async () => {
    const originalInnerHeight = window.innerHeight;
    const setViewportHeight = async (height: number): Promise<void> => {
      window.innerHeight = height;
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(window.innerHeight).toBe(height);
    };

    try {
      await setViewportHeight(650);
      vi.stubGlobal("matchMedia", () => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
      const compactWeek = feed("week", {
        items: [
          {
            id: "one",
            original_occurrence_key: "one-key",
            start: "2026-12-18T08:00",
            end: "2026-12-18T09:00",
            all_day: false,
            safe_label: "First synthetic plan",
            member_accents: [],
          },
          {
            id: "two",
            original_occurrence_key: "two-key",
            start: "2026-12-18T10:00",
            end: "2026-12-18T11:00",
            all_day: false,
            safe_label: "Second synthetic plan",
            member_accents: [],
          },
          {
            id: "three",
            original_occurrence_key: "three-key",
            start: "2026-12-18T12:00",
            end: "2026-12-18T13:00",
            all_day: false,
            safe_label: "Third synthetic plan",
            member_accents: [],
          },
        ],
      });
      const initialFeed = deferred<CalendarDisplayFeedResponse>();
      const api = client(initialFeed.promise);

      const view = render(
        <CalendarDisplayPage
          client={api}
          now={() => new Date("2026-12-18T07:30:00Z")}
        />,
      );

      try {
        await act(async () => {
          initialFeed.resolve(response(compactWeek));
          await initialFeed.promise;
        });
        expect(
          await screen.findByLabelText("Seven day schedule"),
        ).toBeVisible();
        expect(screen.getByText("First synthetic plan")).toBeInTheDocument();
        expect(screen.getByText("Second synthetic plan")).toBeInTheDocument();
        expect(
          screen.queryByText("Third synthetic plan"),
        ).not.toBeInTheDocument();
        expect(screen.getByText("3 plans")).toBeVisible();

        await setViewportHeight(900);
        expect(screen.getByText("First synthetic plan")).toBeInTheDocument();
        expect(screen.getByText("Second synthetic plan")).toBeInTheDocument();
        expect(screen.getByText("Third synthetic plan")).toBeInTheDocument();
        expect(screen.queryByText("3 plans")).not.toBeInTheDocument();

        await setViewportHeight(650);
        expect(screen.getByText("First synthetic plan")).toBeInTheDocument();
        expect(screen.getByText("Second synthetic plan")).toBeInTheDocument();
        expect(
          screen.queryByText("Third synthetic plan"),
        ).not.toBeInTheDocument();
        expect(screen.getByText("3 plans")).toBeVisible();
      } finally {
        view.unmount();
      }
    } finally {
      await setViewportHeight(originalInnerHeight);
    }
  });

  it("marks an unrefreshed feed stale and clears it at its authorization limit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:30:00Z"));
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const api = client(
      response(feed("today", { valid_until: "2026-12-18T10:35:00Z" })),
    );

    render(<CalendarDisplayPage client={api} />);
    await act(async () => Promise.resolve());
    expect(screen.getByText("Current plan")).toBeVisible();

    act(() => vi.advanceTimersByTime(90_000));
    expect(screen.getByText("Schedule may be out of date")).toBeVisible();
    act(() => vi.advanceTimersByTime(210_000));
    expect(screen.getByText("Reconnecting securely…")).toBeVisible();
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();
  });

  it("rotates only approved covered presets and reveals idle controls by keyboard", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:30:00Z"));
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const rotating = feed("month", {
      policy: policy("month", { rotate_presets: ["today"] }),
    });
    const api = client(response(rotating));

    render(
      <CalendarDisplayPage
        client={api}
        now={() => new Date("2026-12-18T10:30:00Z")}
      />,
    );
    await act(async () => Promise.resolve());
    expect(screen.getByLabelText("Month grid")).toBeVisible();

    act(() => vi.advanceTimersByTime(10_000));
    expect(
      screen.queryByRole("navigation", { name: "Display controls" }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(
      screen.getByRole("navigation", { name: "Display controls" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Current plan")).toBeVisible();

    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByLabelText("Current plan")).toBeVisible();
  });

  it("keeps a manual covered view across refreshes and returns after two idle minutes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:30:00Z"));
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const rotating = feed("month", {
      policy: policy("month", { rotate_presets: ["today"] }),
    });
    const api = client(response(rotating));

    render(
      <CalendarDisplayPage
        client={api}
        now={() => new Date("2026-12-18T10:30:00Z")}
      />,
    );
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByRole("button", { name: "today" }));
    expect(screen.getByLabelText("Current plan")).toBeVisible();

    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    await act(async () => Promise.resolve());
    expect(api.calendarDisplayFeed).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Current plan")).toBeVisible();

    await act(async () => vi.advanceTimersByTime(119_999));
    expect(screen.getByLabelText("Current plan")).toBeVisible();
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.getByLabelText("Month grid")).toBeVisible();
  });

  it("does not rotate approved presets when reduced motion is requested", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:30:00Z"));
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const rotating = feed("month", {
      policy: policy("month", { rotate_presets: ["today"] }),
    });

    render(<CalendarDisplayPage client={client(response(rotating))} />);
    await act(async () => Promise.resolve());
    expect(screen.getByLabelText("Month grid")).toBeVisible();
    act(() => vi.advanceTimersByTime(90_000));
    expect(screen.getByLabelText("Month grid")).toBeVisible();
  });

  it("blanks for an overnight sleep schedule and fully revalidates after wake", async () => {
    vi.useFakeTimers();
    let now = new Date("2026-12-18T23:00:00Z");
    vi.setSystemTime(now);
    localStorage.setItem(DISPLAY_ID_STORAGE, "display-1");
    const sleepingFeed = feed("today", {
      policy: policy("today", {
        sleep_schedule: {
          enabled: true,
          start: "22:00",
          end: "06:00",
          timezone: "UTC",
        },
      }),
      valid_until: "2026-12-19T06:00:00Z",
    });
    const awakeFeed = feed("today", {
      generated_at: "2026-12-19T06:01:00Z",
      valid_until: "2026-12-19T06:06:00Z",
      household_date: "2026-12-19",
      policy: sleepingFeed.policy,
    });
    const api = client(response(sleepingFeed));
    vi.mocked(api.calendarDisplayFeed)
      .mockResolvedValueOnce(response(sleepingFeed))
      .mockResolvedValueOnce(response(awakeFeed));

    render(<CalendarDisplayPage client={api} now={() => now} />);
    await act(async () => Promise.resolve());
    expect(screen.getByLabelText("Display sleeping")).toBeVisible();
    expect(screen.queryByText("Current plan")).not.toBeInTheDocument();

    now = new Date("2026-12-19T06:01:00Z");
    vi.setSystemTime(now);
    act(() => vi.advanceTimersByTime(1_000));
    await act(async () => Promise.resolve());
    expect(api.calendarDisplayFeed).toHaveBeenLastCalledWith(
      { display_id: "display-1" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByLabelText("Current plan")).toBeVisible();
  });
});
