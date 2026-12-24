import { Platform } from "react-native";

import { loadNativePushRuntime } from "../features/notifications/lib/nativePushRuntime.android";

export type NativePushOwnerReadiness = {
  bootstrapping: boolean;
  sessionIndeterminate: boolean;
  signedIn: boolean;
  modulesResolved: boolean;
};

export function nativePushOwnerPending({
  bootstrapping,
  sessionIndeterminate,
  signedIn,
  modulesResolved,
}: NativePushOwnerReadiness): boolean {
  return (
    bootstrapping || sessionIndeterminate || (signedIn && !modulesResolved)
  );
}

export async function retireAndroidReminderSession(
  current: () => boolean,
): Promise<void> {
  if (Platform.OS !== "android" || !current()) return;
  try {
    const runtime = await loadNativePushRuntime();
    if (!current() || runtime === null) return;
    // Native retirement is atomic even when bridge promise settlement is delayed.
    void runtime.disable().catch(() => undefined);
  } catch {
    // Missing native support must not block authentication transitions.
  }
}
