import { act, renderHook } from "@testing-library/react-native";
import { afterEach, expect, it, jest } from "@jest/globals";
import { AppState } from "react-native";

import { useHouseholdCalendarClock } from "./useHouseholdCalendarClock";
import { householdCalendarClock } from "../lib/calendarClock";

type ClockProps = { authorized: boolean; timezone: string | null };

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("uses real instants across the America/Chicago DST gap", () => {
  expect(
    householdCalendarClock(new Date("2026-03-08T07:59:00Z"), "America/Chicago")
      ?.time,
  ).toBe("01:59");
  expect(
    householdCalendarClock(new Date("2026-03-08T08:00:00Z"), "America/Chicago")
      ?.time,
  ).toBe("03:00");
});

it("updates immediately for a verified server-zone change and cleans up on revocation", () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2027-01-01T00:30:00Z"));
  const remove = jest.fn();
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove });
  const { result, rerender, unmount } = renderHook(
    ({ authorized, timezone }: ClockProps) =>
      useHouseholdCalendarClock(timezone, authorized),
    {
      initialProps: {
        authorized: true,
        timezone: "America/Chicago" as string | null,
      },
    },
  );

  expect(result.current.clock?.date).toBe("2026-12-31");
  act(() => rerender({ authorized: true, timezone: "Pacific/Kiritimati" }));
  expect(result.current.clock?.date).toBe("2027-01-01");
  act(() => rerender({ authorized: false, timezone: null }));
  expect(result.current.clock).toBeNull();
  expect(remove).toHaveBeenCalledTimes(2);
  unmount();
});
