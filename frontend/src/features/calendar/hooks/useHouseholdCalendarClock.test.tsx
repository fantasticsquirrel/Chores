import { act, renderHook } from "@testing-library/react";

import { useHouseholdCalendarClock } from "./useHouseholdCalendarClock";

describe("useHouseholdCalendarClock", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("crosses the DST gap at the next real minute and applies server-zone changes immediately", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:59:30Z"));
    const { result, rerender } = renderHook(
      ({ timezone }) => useHouseholdCalendarClock(timezone),
      { initialProps: { timezone: "America/Chicago" as string | null } },
    );

    expect(result.current.clock).toEqual({
      date: "2026-03-08",
      minute: 119,
    });
    await act(async () => vi.advanceTimersByTimeAsync(30_010));
    expect(result.current.clock).toEqual({
      date: "2026-03-08",
      minute: 180,
    });

    rerender({ timezone: "Pacific/Kiritimati" });
    expect(result.current.clock).toEqual({
      date: "2026-03-08",
      minute: 22 * 60,
    });
  });

  it("removes wake listeners and its timer when authorization disappears", () => {
    vi.useFakeTimers();
    const removeDocument = vi.spyOn(document, "removeEventListener");
    const removeWindow = vi.spyOn(window, "removeEventListener");
    const { rerender, unmount } = renderHook(
      ({ timezone }) => useHouseholdCalendarClock(timezone),
      { initialProps: { timezone: "Europe/Berlin" as string | null } },
    );

    expect(vi.getTimerCount()).toBe(1);
    rerender({ timezone: null });
    expect(vi.getTimerCount()).toBe(0);
    expect(removeDocument).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
    expect(removeWindow).toHaveBeenCalledWith("focus", expect.any(Function));
    expect(removeWindow).toHaveBeenCalledWith("pageshow", expect.any(Function));
    unmount();
  });
});
