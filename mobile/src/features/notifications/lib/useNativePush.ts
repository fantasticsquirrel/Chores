import type { AuthSessionResponse, FamilyModule } from "../../../api/models";
import type { AppTab } from "../../../navigation/types";
import type { NativePushState } from "./nativePushController";
import type { RelatedNavigationContext } from "./relatedTab";
export interface NativePushBinding {
  state: NativePushState;
  enable(moduleKey?: string): void;
  disable(): void;
  refresh(): void;
}
const inert: NativePushBinding = {
  state: {status: "unavailable", busy: false, hasRegistration: false, message: "Phone reminders are not available in this preview."},
  enable: () => undefined,
  disable: () => undefined,
  refresh: () => undefined,
};
export function useNativePush(_session: AuthSessionResponse | null, _modules: FamilyModule[], _onNavigate: (tab: AppTab, context?: RelatedNavigationContext) => void, _bootstrapping = false): NativePushBinding {
  return inert;
}
