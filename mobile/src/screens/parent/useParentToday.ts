import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import {
  createParentTodayController,
  type TodaySectionKey,
} from "@family-manager/family-api";

import { apiClient } from "../../api/client";

const MAX_TIMER_DELAY_MS = 2_147_483_647;

export function useParentToday({
  enabled,
  permissionScope,
}: {
  enabled: boolean;
  permissionScope: string;
}) {
  const controller = useMemo(
    () =>
      createParentTodayController((section, options) =>
        apiClient.getParentToday(section, options),
      ),
    [permissionScope],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const refresh = useCallback(() => controller.refresh(), [controller]);
  const retry = useCallback(
    (section: TodaySectionKey) => controller.retry(section),
    [controller],
  );

  useEffect(() => {
    if (enabled) void controller.refresh();
    else controller.clear();
    return () => controller.clear();
  }, [controller, enabled]);

  useEffect(
    () =>
      apiClient.subscribeAuthentication(() => {
        controller.clear();
      }),
    [controller],
  );

  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") void controller.refresh();
    });
    return () => subscription.remove();
  }, [controller, enabled]);

  useEffect(() => {
    if (!enabled || state.data === null) return;
    const boundary = Date.parse(state.data.next_day_at);
    if (!Number.isFinite(boundary)) return;
    const delay = Math.min(
      Math.max(0, boundary - Date.now()),
      MAX_TIMER_DELAY_MS,
    );
    const timer = setTimeout(() => void controller.refresh(), delay);
    return () => clearTimeout(timer);
  }, [controller, enabled, state.data?.next_day_at]);

  return { controller, refresh, retry, state };
}
