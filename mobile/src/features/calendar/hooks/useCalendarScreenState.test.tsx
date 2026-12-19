import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { beforeEach, expect, it } from "@jest/globals";

import { useCalendarScreenState } from "./useCalendarScreenState";

beforeEach(async () => {
  await AsyncStorage.clear();
});

it("keeps view, week, and time preferences isolated while following each actor's household date", async () => {
  await AsyncStorage.setItem(
    "calendar-native:7:1",
    JSON.stringify({ mode: "week", weekStart: "MO", timeFormat: "24h" }),
  );
  await AsyncStorage.setItem(
    "calendar-native:8:2",
    JSON.stringify({ mode: "month", weekStart: "SU", timeFormat: "12h" }),
  );
  const view = renderHook(
    (props: { actorKey: string; householdToday: string; parent: boolean }) =>
      useCalendarScreenState({ ...props, initialIntent: null }),
    {
      initialProps: {
        actorKey: "7:1:PARENT",
        householdToday: "2027-01-01",
        parent: true,
      },
    },
  );

  await waitFor(() => expect(view.result.current.mode).toBe("week"));
  expect(view.result.current).toMatchObject({
    anchor: "2027-01-01",
    timeFormat: "24h",
    weekStart: "MO",
  });

  act(() =>
    view.rerender({
      actorKey: "8:2:PARENT",
      householdToday: "2026-12-31",
      parent: true,
    }),
  );
  await waitFor(() => expect(view.result.current.mode).toBe("month"));
  expect(view.result.current).toMatchObject({
    anchor: "2026-12-31",
    timeFormat: "12h",
    weekStart: "SU",
  });
});

it("keeps an explicit initial date as a deliberate Day instead of relabeling it Today", async () => {
  const { result, unmount } = renderHook(() =>
    useCalendarScreenState({
      actorKey: "7:1:PARENT",
      householdToday: "2027-01-01",
      initialIntent: { date: "2026-12-18", kind: "calendar" },
      parent: false,
    }),
  );
  await act(async () => Promise.resolve());

  expect(result.current.anchor).toBe("2026-12-18");
  expect(result.current.mode).toBe("day");
  unmount();
});
