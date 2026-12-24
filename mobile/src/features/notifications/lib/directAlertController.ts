import { ApiClientError, type ApiClient } from "../../../api/client";
import type {
  AuthSessionResponse,
  DirectAlertModule,
  DirectAlertSnapshot,
  FamilyModule,
} from "../../../api/models";
import type { AppTab } from "../../../navigation/types";
import type { NativePushState } from "./nativePushController";

export type DirectStatus = {
  binding: string | null;
  modules: string[];
  permitted: boolean;
  lastSyncMs: number;
  validUntilMs: number;
};

type CheckedDirectStatus = Omit<DirectStatus, "modules"> & {
  modules: DirectAlertModule[];
};

export interface DirectAlertRuntime {
  status(): Promise<DirectStatus>;
  enable(
    baseUrl: string,
    userId: number,
    householdId: number,
    binding: string,
    moduleKey: DirectAlertModule,
  ): Promise<DirectStatus>;
  sync(): Promise<DirectStatus>;
  disable(): Promise<void>;
  takeOpened(): Promise<boolean>;
  requestPermission(): Promise<boolean>;
  isActive(): boolean;
  listen(onForeground: () => void, onBackground: () => void): () => void;
}

type Options = {
  api: ApiClient;
  session: AuthSessionResponse;
  modules: () => FamilyModule[];
  runtime: DirectAlertRuntime;
  onState: (state: NativePushState) => void;
  onNavigate: (tab: AppTab) => void;
  now?: () => number;
};

export const DIRECT_ALERT_DEBOUNCE_MS = 300;
export const DIRECT_ALERT_POLL_MS = 30_000;
const bindingPattern = /^[a-f0-9]{64}$/;
const keyPattern = /^[a-f0-9]{64}$/;
class DirectRevocationError extends Error {}

export class DirectAlertController {
  state: NativePushState = {
    status: "loading",
    busy: false,
    hasRegistration: false,
    message: "Checking phone reminders...",
  };

  private readonly generation: number;
  private alive = true;
  private started = false;
  private locked = false;
  private pendingRefresh = false;
  private active: boolean;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private removeLifecycle?: () => void;
  private removeAuth?: () => void;
  private removeChanges?: () => void;
  private knownStatus: CheckedDirectStatus | null = null;
  private calendarConsentOperation: string | null = null;

  constructor(private readonly options: Options) {
    this.generation = options.api.authenticationGeneration;
    this.active = options.runtime.isActive();
    this.removeAuth = options.api.subscribeAuthentication(() => {
      if (!this.current()) this.retireForAuthentication();
    });
    this.removeChanges = options.api.subscribeDirectAlertChanges(() => this.refresh());
  }

  private current = () =>
    this.alive &&
    this.generation === this.options.api.authenticationGeneration;

  private publish(
    status: NativePushState["status"],
    message: string,
    enabledModules?: DirectAlertModule[],
  ) {
    if (!this.current()) return;
    const verifiedModules = status === "enabled"
      ? enabledModules ?? this.state.enabledModules
      : undefined;
    this.state = {
      status,
      message,
      busy: this.locked,
      hasRegistration: this.knownStatus?.binding != null,
      ...(verifiedModules ? { enabledModules: [...verifiedModules] } : {}),
    };
    this.options.onState(this.state);
  }

  private async authenticated<T>(operation: () => Promise<T>): Promise<T> {
    const result = await this.options.api.withAuthentication(
      this.generation,
      operation,
      this.current,
    );
    if (!this.current()) throw new Error("Cancelled");
    return result;
  }

  async start(): Promise<void> {
    if (this.started || !this.current()) return;
    this.started = true;
    this.removeLifecycle = this.options.runtime.listen(
      () => {
        this.active = true;
        this.refresh();
      },
      () => {
        this.active = false;
        this.clearDebounce();
      },
    );
    this.pollTimer = setInterval(() => {
      if (this.active) this.refresh();
    }, DIRECT_ALERT_POLL_MS);
    await this.runRefresh();
  }

  refresh(): void {
    if (!this.started || !this.current() || !this.active) return;
    this.pendingRefresh = true;
    if (this.debounceTimer !== null) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.pendingRefresh) return;
      this.pendingRefresh = false;
      void this.runRefresh();
    }, DIRECT_ALERT_DEBOUNCE_MS);
  }

  private async runRefresh(): Promise<void> {
    if (!this.started || !this.current()) return;
    if (this.locked) {
      this.pendingRefresh = true;
      return;
    }
    this.locked = true;
    this.publish("loading", "Checking phone reminders...");
    try {
      const verified = await this.reconcile();
      if (verified && this.current() && await this.options.runtime.takeOpened()) {
        if (this.current()) this.options.onNavigate("notifications");
      }
    } catch (error) {
      if (!this.current()) return;
      if (
        error instanceof DirectRevocationError ||
        (error instanceof ApiClientError && [401, 403].includes(error.status))
      ) {
        await this.clearLocal();
        this.publish("off", "Phone reminders were cleared. Sign in and enable a reminder channel again.");
      } else {
        this.publish("error", "Could not check phone reminders. Try again; occasional delays are possible.");
      }
    } finally {
      if (!this.current()) return;
      this.locked = false;
      this.publish(this.state.status, this.state.message);
      this.flushPendingRefresh();
    }
  }

  private async reconcile(): Promise<boolean> {
    const status = checkedStatus(await this.options.runtime.status());
    if (!this.current()) return false;
    this.knownStatus = status;
    if (status.binding === null) {
      this.publish("off", "Phone reminders are off. Choose what to enable.");
      return false;
    }
    if (status.modules.some((key) => !this.hasModule(key))) {
      await this.clearLocal();
      this.publish("off", "Phone reminders were cleared because module access changed.");
      return false;
    }
    const snapshot = checkedSnapshot(
      await this.authenticated(() => this.options.api.directAlertSnapshot()),
      this.options.session,
    );
    if (status.binding !== snapshot.binding) {
      await this.clearLocal();
      this.publish("off", "Phone reminders were cleared after the signed-in account changed.");
      return false;
    }
    const synced = checkedStatus(await this.options.runtime.sync());
    if (!this.current()) return false;
    this.knownStatus = synced;
    if (!activeLease(synced, this.now())) {
      await this.clearLocal();
      this.publish("off", "Phone reminders need to sync again before live delivery is available.");
      return false;
    }
    if (
      synced.binding !== snapshot.binding ||
      synced.modules.some((key) => !this.hasModule(key) || !snapshot.enabled.includes(key))
    ) {
      await this.clearLocal();
      this.publish("off", "Phone reminders could not be verified and were cleared.");
      return false;
    }
    if (!synced.permitted || synced.modules.length === 0) {
      this.publish("off", synced.permitted
        ? "Phone reminders are off. Explicit reminder channel selection is needed."
        : "Phone reminder permission is off in system settings.");
      return true;
    }
    this.publish("enabled", `Phone reminders enabled for ${synced.modules.join(" and ")}. Offline reminders use the last sync and may be late.`, synced.modules);
    return true;
  }

  async enable(moduleKey?: string): Promise<void> {
    if (!this.started || !this.current() || this.locked) return;
    if (!isDirectModule(moduleKey) || !this.hasModule(moduleKey)) {
      this.publish("error", "That reminder channel is not available for this account.");
      return;
    }
    this.locked = true;
    this.publish(this.state.status, `Enabling ${moduleKey} phone reminders...`);
    try {
      // Native status creates/maintains the Android notification channel but never prompts.
      this.knownStatus = checkedStatus(await this.options.runtime.status());
      const permitted = await this.options.runtime.requestPermission();
      if (!this.current()) return;
      if (!permitted) {
        this.publish("off", "Phone reminder permission was not granted. No reminder channel was enabled.");
        return;
      }
      await this.enableServerChannel(moduleKey);
      const snapshot = checkedSnapshot(
        await this.authenticated(() => this.options.api.directAlertSnapshot()),
        this.options.session,
      );
      if (!snapshot.enabled.includes(moduleKey)) throw new Error("Channel not authorized");
      const enabled = checkedStatus(await this.options.runtime.enable(
        trustedBaseUrl(this.options.api.apiBaseUrl),
        this.options.session.user.id,
        this.options.session.user.household_id,
        snapshot.binding,
        moduleKey,
      ));
      if (!this.current()) return;
      const confirmed = checkedStatus(await this.options.runtime.status());
      if (
        enabled.binding !== snapshot.binding ||
        confirmed.binding !== snapshot.binding ||
        !enabled.modules.includes(moduleKey) ||
        !confirmed.modules.includes(moduleKey) ||
        confirmed.modules.some((key) => !this.hasModule(key) || !snapshot.enabled.includes(key)) ||
        !confirmed.permitted ||
        !activeLease(enabled, this.now()) ||
        !activeLease(confirmed, this.now())
      ) throw new Error("Native readback failed");
      this.knownStatus = confirmed;
      this.calendarConsentOperation = null;
      this.publish("enabled", `Phone reminders enabled for ${confirmed.modules.join(" and ")}. Offline reminders use the last sync and may be late.`, confirmed.modules);
    } catch (error) {
      if (!this.current()) return;
      if (
        error instanceof DirectRevocationError ||
        (error instanceof ApiClientError && [401, 403].includes(error.status))
      ) {
        await this.clearLocal();
        this.publish("off", "Phone reminders were cleared. Sign in again to enable them.");
      } else {
        this.publish("error", "Could not verify phone reminders. Try again.");
      }
    } finally {
      if (!this.current()) return;
      this.locked = false;
      this.publish(this.state.status, this.state.message);
      this.flushPendingRefresh();
    }
  }

  private async enableServerChannel(moduleKey: DirectAlertModule): Promise<void> {
    if (moduleKey === "chores") {
      const before = await this.authenticated(() => this.options.api.getNotificationSettings());
      if (before.chores?.native_push_enabled !== true) {
        await this.authenticated(() =>
          this.options.api.updateNotificationSettings("chores", { native_push_enabled: true }),
        );
      }
      const after = await this.authenticated(() => this.options.api.getNotificationSettings());
      if (after.chores?.native_push_enabled !== true) throw new Error("Chore channel readback failed");
      return;
    }
    const before = await this.authenticated(() => this.options.api.calendarReminderPreferences());
    const native = before.preferences.channel_states.find((channel) => channel.channel === "native_push");
    if (native?.state !== "enabled") {
      this.calendarConsentOperation ??=
        `direct-calendar-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await this.authenticated(() => this.options.api.calendarReminderPreferencesUpdate({
        operation_id: this.calendarConsentOperation!,
        expected_version: before.preferences.version,
        changes: { native_push_state: "enabled" },
      }));
    }
    const after = await this.authenticated(() => this.options.api.calendarReminderPreferences());
    if (!after.preferences.channel_states.some(
      (channel) => channel.channel === "native_push" && channel.state === "enabled",
    )) throw new Error("Calendar channel readback failed");
  }

  async disable(): Promise<void> {
    if (!this.started || !this.current() || this.locked) return;
    this.locked = true;
    this.publish(this.state.status, "Disabling phone reminders...");
    try {
      await this.clearLocal();
      const confirmed = checkedStatus(await this.options.runtime.status());
      this.knownStatus = confirmed;
      if (confirmed.binding !== null || confirmed.modules.length > 0) throw new Error("Disable readback failed");
      this.publish("off", "Phone reminders are off. Browser and other devices are unchanged.");
    } catch {
      this.publish("error", "Could not verify phone reminders are off. Try again.");
    } finally {
      if (!this.current()) return;
      this.locked = false;
      this.publish(this.state.status, this.state.message);
      this.flushPendingRefresh();
    }
  }

  private async clearLocal(): Promise<void> {
    await this.options.runtime.disable();
    this.knownStatus = {
      binding: null,
      modules: [],
      permitted: this.knownStatus?.permitted ?? false,
      lastSyncMs: 0,
      validUntilMs: 0,
    };
  }

  private hasModule(key: string): boolean {
    return isDirectModule(key) && this.options.modules().some((module) => module.key === key);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private retireForAuthentication() {
    if (!this.alive) return;
    this.alive = false;
    this.stopTimers();
    this.removeLifecycle?.();
    this.removeAuth?.();
    this.removeChanges?.();
    void this.options.runtime.disable().catch(() => undefined);
    this.state = {
      status: "signed-out",
      busy: false,
      hasRegistration: false,
      message: "Phone reminders were cleared. Sign in to enable them.",
    };
    this.options.onState(this.state);
  }

  dispose(): void {
    if (!this.alive) return;
    this.alive = false;
    this.stopTimers();
    this.removeLifecycle?.();
    this.removeAuth?.();
    this.removeChanges?.();
  }

  private clearDebounce() {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    this.pendingRefresh = false;
  }

  private flushPendingRefresh() {
    if (!this.pendingRefresh || !this.active || !this.current()) return;
    this.pendingRefresh = false;
    this.refresh();
  }

  private stopTimers() {
    this.clearDebounce();
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }
}

function isDirectModule(value: unknown): value is DirectAlertModule {
  return value === "calendar" || value === "chores";
}

function checkedStatus(value: DirectStatus): CheckedDirectStatus {
  if (
    !value ||
    (value.binding !== null && !bindingPattern.test(value.binding)) ||
    !Array.isArray(value.modules) ||
    typeof value.permitted !== "boolean" ||
    !Number.isSafeInteger(value.lastSyncMs) ||
    !Number.isSafeInteger(value.validUntilMs)
  ) throw new Error("Invalid direct status");
  const modules: DirectAlertModule[] = [];
  for (const module of value.modules) {
    if (!isDirectModule(module)) throw new Error("Invalid direct status");
    modules.push(module);
  }
  if (new Set(modules).size !== modules.length) throw new Error("Invalid direct status");
  return {
    binding: value.binding,
    modules,
    permitted: value.permitted,
    lastSyncMs: value.lastSyncMs,
    validUntilMs: value.validUntilMs,
  };
}

function activeLease(status: CheckedDirectStatus, nowMs: number): boolean {
  return status.lastSyncMs > 0 &&
    status.validUntilMs > status.lastSyncMs &&
    status.validUntilMs > nowMs;
}

function checkedSnapshot(
  value: DirectAlertSnapshot,
  session: AuthSessionResponse,
): DirectAlertSnapshot {
  if (
    value &&
    value.version === 1 &&
    (value.user_id !== session.user.id || value.household_id !== session.user.household_id)
  ) throw new DirectRevocationError("Direct alert actor changed");
  if (
    !value ||
    value.version !== 1 ||
    value.user_id !== session.user.id ||
    value.household_id !== session.user.household_id ||
    !bindingPattern.test(value.binding) ||
    !Number.isSafeInteger(value.now_ms) ||
    !Number.isSafeInteger(value.valid_until_ms) ||
    value.valid_until_ms <= value.now_ms ||
    value.valid_until_ms - value.now_ms > 86_400_000 ||
    !Array.isArray(value.enabled) ||
    value.enabled.some((module) => !isDirectModule(module)) ||
    new Set(value.enabled).size !== value.enabled.length ||
    !Array.isArray(value.alerts) ||
    value.alerts.length > 256 ||
    value.alerts.some((alert) =>
      !alert ||
      !keyPattern.test(alert.key) ||
      !isDirectModule(alert.module) ||
      !Number.isSafeInteger(alert.due_ms) ||
      !Number.isSafeInteger(alert.expires_ms) ||
      alert.expires_ms <= alert.due_ms
    ) ||
    new Set(value.alerts.map((alert) => alert.key)).size !== value.alerts.length
  ) throw new Error("Invalid direct snapshot");
  return value;
}

function trustedBaseUrl(value: string): string {
  const parsed = new URL(value);
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname.replace(/\/$/, "") !== "/chore-api"
  ) throw new Error("Invalid direct alert API base");
  return parsed.toString().replace(/\/$/, "");
}
