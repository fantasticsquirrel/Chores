import { requireOptionalNativeModule } from "expo-modules-core";
import { AppState, PermissionsAndroid, Platform } from "react-native";

import type { DirectAlertRuntime, DirectStatus } from "./directAlertController";

type FamilyDirectAlertsModule = {
  status(): Promise<DirectStatus>;
  enable(baseUrl: string, userId: number, householdId: number, binding: string, moduleKey: string): Promise<DirectStatus>;
  sync(): Promise<DirectStatus>;
  disable(): Promise<void>;
  takeOpened(): Promise<boolean>;
};

export async function loadNativePushRuntime(): Promise<DirectAlertRuntime | null> {
  const native = requireOptionalNativeModule<FamilyDirectAlertsModule>("FamilyDirectAlerts");
  if (native === null) return null;
  return {
    status: () => native.status(),
    enable: (baseUrl, userId, householdId, binding, moduleKey) => native.enable(baseUrl, userId, householdId, binding, moduleKey),
    sync: () => native.sync(),
    disable: () => native.disable(),
    takeOpened: () => native.takeOpened(),
    requestPermission: async () => {
      if (Number(Platform.Version) < 33) return true;
      return (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) === PermissionsAndroid.RESULTS.GRANTED;
    },
    isActive: () => AppState.currentState === "active",
    listen: (onForeground, onBackground) => {
      const listener = AppState.addEventListener("change", (state) => {
        if (state === "active") onForeground(); else onBackground();
      });
      return () => listener.remove();
    },
  };
}
