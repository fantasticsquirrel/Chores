import type { ApiClient } from "../../../api/client";
import type { AuthSessionResponse, FamilyModule, NativePushPlatform, NativePushSubscriptionResponse, ExpoPushToken } from "../../../api/models";
import type { AppTab } from "../../../navigation/types";
import { relatedTab } from "./relatedTab";
import type { RelatedNavigationContext } from "./relatedTab";

export interface NativePushRuntime {
  platform: NativePushPlatform;
  projectId: string | null;
  isDevice: boolean;
  channel(): Promise<void>;
  permission(): Promise<boolean>;
  requestPermission(): Promise<boolean>;
  token(): Promise<string>;
  listen(response: (data: unknown) => void, rotate: () => void, received: () => void): () => void;
  lastResponse(): Promise<unknown>;
}
export type NativePushState = {
  status: "loading" | "off" | "enabled" | "unavailable" | "error" | "signed-out";
  busy: boolean;
  hasRegistration: boolean;
  message: string;
  enabledModules?: string[];
};
type Options = {
  api: ApiClient;
  session: AuthSessionResponse;
  modules: () => FamilyModule[];
  loadRuntime: () => Promise<NativePushRuntime | null>;
  onState: (state: NativePushState) => void;
  onNavigate: (tab: AppTab, context?: RelatedNavigationContext) => void;
};
const genericMessage = "You have a household notification.";

// Owns one authenticated shell lifetime, not one inbox-screen mount.
export class NativePushController {
  state: NativePushState = { status: "loading", busy: false, hasRegistration: false, message: "Checking device notifications..." };
  private readonly generation: number;
  private alive = true;
  private started = false;
  private locked = false;
  private optedIn = false;
  private runtime: NativePushRuntime | null = null;
  private enabled = false;
  private pushAuthorized = false;
  private removeListeners?: () => void;
  private removeAuth?: () => void;
  private responseSequence = 0;
  private calendarConsentOperation: string | null = null;

  constructor(private options: Options) {
    this.generation = options.api.authenticationGeneration;
    this.removeAuth = options.api.subscribeAuthentication(() => {
      if (!this.current()) this.dispose(true);
    });
  }
  private current = () => this.alive && this.generation === this.options.api.authenticationGeneration;
  private publish(status: NativePushState["status"], message: string) {
    if (!this.current()) return;
    this.state = { status, message, busy: this.locked, hasRegistration: this.optedIn };
    this.options.onState(this.state);
  }
  private async authenticated<T>(operation: () => Promise<T>): Promise<T> {
    const result = await this.options.api.withAuthentication(this.generation, operation, this.current);
    if (!this.current()) throw new Error("Cancelled");
    return result;
  }
  private async inventory() {
    const result = await this.authenticated(() => this.options.api.listNativePushSubscriptions());
    if (!Array.isArray(result.items) || result.items.some(row => !Number.isSafeInteger(row.id) || row.id < 1 || !["android", "ios"].includes(row.platform) || typeof row.enabled !== "boolean")) throw new Error("Invalid inventory");
    const rows = result.items.filter(row => row.enabled);
    this.optedIn = rows.length > 0;
    return rows;
  }
  private hasModule(key: string) {
    return this.options.modules().some(module => module.key === key);
  }
  private async hasPushPolicy() {
    if (this.hasModule("chores")) {
      const settings = await this.authenticated(() => this.options.api.getNotificationSettings());
      if (settings.chores?.push_enabled === true) return true;
    }
    if (this.hasModule("calendar")) {
      const response = await this.authenticated(() => this.options.api.calendarReminderPreferences());
      return response.preferences.channel_states.some(channel => channel.channel === "native_push" && channel.state === "enabled");
    }
    return false;
  }
  async start() {
    if (this.started || !this.current()) return;
    this.started = true;
    await this.refresh();
  }
  // Read-only recovery: never prompt, acquire a token or register implicitly.
  async refresh() {
    if (!this.started || !this.current() || this.locked) return;
    this.locked = true;
    this.responseSequence++;
    this.removeListeners?.();
    this.removeListeners = undefined;
    this.runtime = null;
    this.enabled = false;
    this.pushAuthorized = false;
    this.publish("loading", "Checking device notifications...");
    try {
      const config = await this.authenticated(() => this.options.api.getNativePushConfig());
      this.enabled = config.enabled === true;
      await this.inventory();
      this.runtime = await this.options.loadRuntime();
      if (!this.current()) return;
      let coldStart: { sequence: number; response: Promise<unknown> } | null = null;
      if (this.runtime) {
        const sequence = this.responseSequence;
        this.removeListeners = this.runtime.listen(data => { void this.response(data); }, () => {
          if (this.optedIn && this.current()) void this.register(false);
        }, () => {
          if (this.optedIn && this.current()) this.publish(this.state.status, genericMessage);
        });
        coldStart = {
          sequence,
          response: this.runtime.lastResponse().catch(() => null),
        };
      }
      if (!this.enabled || !this.runtime || !this.runtime.isDevice || !this.runtime.projectId) {
        this.publish("unavailable", "Device notifications require an enabled server, a physical device and a configured app build.");
        return;
      }
      const permitted = await this.runtime.permission();
      if (!this.current()) return;
      const active = this.optedIn && permitted && await this.hasPushPolicy();
      this.pushAuthorized = active;
      this.publish(active ? "enabled" : "off", active ? "Device notifications enabled. Delivery is not guaranteed." : this.optedIn ? permitted ? "Device registered, but push preferences are off. Enable to activate an accessible notification channel." : "Notification permission is blocked; this device remains registered. Disable to revoke it, or check system settings." : "Device notifications are off. Enable to request permission.");
      if (active && coldStart) {
        const pending = coldStart;
        void pending.response.then(data => {
          if (this.current() && this.pushAuthorized && pending.sequence === this.responseSequence && data !== null) void this.response(data);
        });
      }
    } catch {
      this.publish("error", "Could not check device notifications. Try again.");
    } finally {
      this.locked = false;
      this.publish(this.state.status, this.state.message);
    }
  }
  enable(moduleKey?: string) { return this.register(true, moduleKey); }
  private async register(explicit: boolean, requestedModuleKey?: string) {
    if (!this.current() || this.locked || !this.started) return;
    const runtime = this.runtime;
    if (!this.enabled || !runtime?.isDevice || !runtime.projectId) {
      this.publish("unavailable", "Device notifications are unavailable in this app build.");
      return;
    }
    this.locked = true;
    this.publish(this.state.status, "Updating device notifications...");
    try {
      // Android requires the channel before the OS permission prompt/token call.
      if (runtime.platform === "android") await runtime.channel();
      if (!this.current()) return;
      const permission = explicit ? await runtime.requestPermission() : await runtime.permission();
      if (!this.current()) return;
      if (!permission) { this.publish("unavailable", "Notification permission was not granted. Check system settings."); return; }
      const token = await runtime.token();
      if (!this.current()) return;
      if (!/^(ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]+\]$/.test(token)) throw new Error("Invalid token");
      const old = await this.inventory();
      const receipt = await this.authenticated(() => this.options.api.createNativePushSubscription({ token: token as ExpoPushToken, platform: runtime.platform }));
      this.checkReceipt(receipt, runtime.platform);
      for (const row of old) {
        if (row.id !== receipt.id) await this.authenticated(() => this.options.api.deleteNativePushSubscription(row.id));
      }
      const rows = await this.inventory();
      if (!rows.some(row => row.id === receipt.id && row.platform === runtime.platform) || rows.some(row => row.id !== receipt.id)) throw new Error("Registration not verified");
      if (explicit) {
        const modules = this.options.modules();
        const selected = requestedModuleKey
          ? modules.find(module => module.key === requestedModuleKey && ["chores", "calendar"].includes(module.key))
          : modules.find(module => ["chores", "calendar"].includes(module.key));
        if (!selected) throw new Error("No accessible push channel");
        if (selected.key === "chores") {
          const settings = await this.authenticated(() => this.options.api.getNotificationSettings());
          if (!settings.chores) throw new Error("No accessible push channel");
          if (!settings.chores.push_enabled)
            await this.authenticated(() => this.options.api.updateNotificationSettings("chores", { push_enabled: true }));
        } else {
          const response = await this.authenticated(() => this.options.api.calendarReminderPreferences());
          const native = response.preferences.channel_states.find(channel => channel.channel === "native_push");
          if (native?.state !== "enabled") {
            this.calendarConsentOperation ??= `native-calendar-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            await this.authenticated(() => this.options.api.calendarReminderPreferencesUpdate({
              operation_id: this.calendarConsentOperation!,
              expected_version: response.preferences.version,
              changes: { native_push_state: "enabled" },
            }));
          }
        }
      }
      if (!await this.hasPushPolicy()) throw new Error("Preferences not verified");
      this.calendarConsentOperation = null;
      this.optedIn = true;
      this.pushAuthorized = true;
      this.publish("enabled", "Device notifications enabled. Delivery is not guaranteed.");
    } catch {
      this.publish("error", "Could not verify device notifications. Try again.");
    } finally {
      this.locked = false;
      this.publish(this.state.status, this.state.message);
    }
  }
  private checkReceipt(receipt: NativePushSubscriptionResponse, platform: NativePushPlatform) {
    if (!Number.isSafeInteger(receipt?.id) || receipt.id < 1 || receipt.platform !== platform || receipt.enabled !== true) throw new Error("Invalid registration receipt");
  }
  async disable() {
    if (!this.current() || this.locked || !this.started) return;
    this.locked = true;
    this.pushAuthorized = false;
    this.publish(this.state.status, "Disabling device notifications...");
    try {
      const rows = await this.inventory();
      for (const row of rows) await this.authenticated(() => this.options.api.deleteNativePushSubscription(row.id));
      if ((await this.inventory()).length) throw new Error("Deletion not verified");
      this.optedIn = false;
      this.publish("off", "Device notifications are off. Other devices and browser preferences are unchanged.");
    } catch {
      this.publish("error", "Could not verify device notifications are off. Try again.");
    } finally {
      this.locked = false;
      this.publish(this.state.status, this.state.message);
    }
  }
  private async response(data: unknown) {
    const sequence = ++this.responseSequence;
    if (!this.current() || !this.pushAuthorized || !data || typeof data !== "object") return;
    const payload = data as Record<string, unknown>;
    if (Object.keys(payload).some(key => key !== "notification_id") || !Number.isSafeInteger(payload.notification_id) || Number(payload.notification_id) < 1) return;
    try {
      const notificationId = Number(payload.notification_id);
      const item = await this.authenticated(() => this.options.api.getNotification(notificationId));
      if (!this.current() || sequence !== this.responseSequence) return;
      if (item.id !== notificationId) return;
      const parent = ["PARENT", "PARENT_ADMIN"].includes(this.options.session.user.role);
      const destination = relatedTab(item, this.options.modules(), parent);
      if (destination) {
        if (destination.context) this.options.onNavigate(destination.tab, destination.context);
        else this.options.onNavigate(destination.tab);
      }
    } catch { /* Fail closed; no provider URL or foreign notification navigation. */ }
  }
  dispose(signedOut = false) {
    if (!this.alive) return;
    this.alive = false;
    this.pushAuthorized = false;
    this.responseSequence++;
    this.removeListeners?.();
    this.removeAuth?.();
    if (signedOut) {
      this.state = { status: "signed-out", busy: false, hasRegistration: false, message: "Sign in to manage device notifications." };
      this.options.onState(this.state);
    }
  }
}
