import { Platform } from "react-native";

import type {
  DirectWakeNative,
  DirectWakeNativeStatus,
  DirectWakeRegistration,
} from "./directWakeController";

type FamilyUnifiedWakeNativeModule = {
  status(): Promise<DirectWakeNativeStatus>;
  pendingRegistration(): Promise<DirectWakeRegistration | null>;
  enable(origin: string): Promise<DirectWakeRegistration>;
  confirm(endpoint: string, binding: string): Promise<void>;
  disable(): Promise<void>;
  addListener(event: "onRegistration", listener: (registration: DirectWakeRegistration) => void): { remove(): void };
};

export function loadUnifiedWakeRuntime(): DirectWakeNative | null {
  if (Platform.OS !== "android") return null;
  try {
    const { requireOptionalNativeModule } = require("expo-modules-core") as typeof import("expo-modules-core");
    const module = requireOptionalNativeModule<FamilyUnifiedWakeNativeModule>("FamilyUnifiedWake");
    if (module === null) return null;
    return {
      status: () => module.status(),
      pendingRegistration: () => module.pendingRegistration(),
      enable: origin => module.enable(origin),
      confirm: (endpoint, binding) => module.confirm(endpoint, binding),
      disable: () => module.disable(),
      addRegistrationListener: listener => {
        const subscription = module.addListener("onRegistration", listener);
        return () => subscription.remove();
      },
    };
  } catch {
    return null;
  }
}
