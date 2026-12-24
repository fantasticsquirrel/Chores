import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiClientError } from "../../../api/client";
import type { AuthSessionResponse, DirectAlertSnapshot, FamilyModule } from "../../../api/models";
import {
  DIRECT_ALERT_DEBOUNCE_MS,
  DirectAlertController,
  type DirectAlertRuntime,
  type DirectStatus,
} from "./directAlertController";

const binding = "a".repeat(64);
const session: AuthSessionResponse = {
  user: {
    id: 13,
    household_id: 7,
    role: "PARENT",
    email: "parent@example.test",
    is_household_owner: false,
  },
};
const chores: FamilyModule = { key: "chores", name: "Chores", description: "", can_manage: true };
const calendar: FamilyModule = { key: "calendar", name: "Calendar", description: "", can_manage: true };

function snapshot(enabled: Array<"calendar" | "chores"> = ["chores"]): DirectAlertSnapshot {
  return {
    version: 1,
    user_id: 13,
    household_id: 7,
    binding,
    now_ms: 1_730_000_000_000,
    valid_until_ms: 1_730_086_400_000,
    enabled,
    alerts: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup({ modules = [chores], initialStatus, permitted = true, now = 1_730_000_000_002 }: {
  modules?: FamilyModule[];
  initialStatus?: Partial<DirectStatus>;
  permitted?: boolean;
  now?: number;
} = {}) {
  let auth = 0;
  let invalidate = () => {};
  let foreground = () => {};
  let status: DirectStatus = {
    binding: null,
    modules: [],
    permitted,
    lastSyncMs: 0,
    validUntilMs: 0,
    ...initialStatus,
  };
  if (status.binding !== null && initialStatus?.lastSyncMs === undefined) {
    status.lastSyncMs = 1_730_000_000_001;
    status.validUntilMs = 1_730_086_400_000;
  }
  const runtime = {
    status: vi.fn(async () => ({ ...status, modules: [...status.modules] })),
    requestPermission: vi.fn(async () => permitted),
    enable: vi.fn(async (_base, _user, _household, nextBinding, moduleKey) => {
      status = {
        binding: nextBinding,
        modules: Array.from(new Set([...status.modules, moduleKey])).sort(),
        permitted: true,
        lastSyncMs: 1_730_000_000_001,
        validUntilMs: 1_730_086_400_000,
      };
      return { ...status, modules: [...status.modules] };
    }),
    sync: vi.fn(async () => ({ ...status, modules: [...status.modules] })),
    disable: vi.fn(async () => {
      status = { binding: null, modules: [], permitted, lastSyncMs: 0, validUntilMs: 0 };
    }),
    takeOpened: vi.fn(async () => false),
    isActive: vi.fn(() => true),
    listen: vi.fn((onForeground) => { foreground = onForeground; return vi.fn(); }),
  } satisfies DirectAlertRuntime;
  const api = {
    apiBaseUrl: "https://family.multihost.ing/chore-api",
    get authenticationGeneration() { return auth; },
    subscribeAuthentication: vi.fn((listener: () => void) => { invalidate = listener; return vi.fn(); }),
    subscribeDirectAlertChanges: vi.fn(() => vi.fn()),
    withAuthentication: vi.fn(async <T>(_generation: number, operation: () => Promise<T>, current: () => boolean) => {
      if (!current()) throw new Error("Authentication request was cancelled.");
      const result = await operation();
      if (!current()) throw new Error("Authentication request was cancelled.");
      return result;
    }),
    directAlertSnapshot: vi.fn(async () => snapshot()),
    getNotificationSettings: vi.fn(async (): Promise<{ chores: { push_enabled: boolean; native_push_enabled?: boolean } }> => ({ chores: { push_enabled: false } })),
    updateNotificationSettings: vi.fn(async () => ({ settings: { native_push_enabled: true } })),
    calendarReminderPreferences: vi.fn(async () => ({ preferences: { version: 2, channel_states: [
      { channel: "in_app", state: "enabled" },
      { channel: "native_push", state: "disabled" },
    ] } })),
    calendarReminderPreferencesUpdate: vi.fn(async () => ({ preferences: { version: 3, channel_states: [
      { channel: "in_app", state: "enabled" },
      { channel: "native_push", state: "enabled" },
    ] } })),
  };
  const publish = vi.fn();
  const navigate = vi.fn();
  const controller = new DirectAlertController({
    api: api as never,
    modules: () => modules,
    onNavigate: navigate,
    onState: publish,
    runtime,
    session,
    now: () => now,
  });
  return {
    api,
    controller,
    foreground: () => foreground(),
    navigate,
    publish,
    replace: () => { auth += 1; invalidate(); },
    runtime,
    setSnapshot: (value: DirectAlertSnapshot) => api.directAlertSnapshot.mockResolvedValue(value),
  };
}

beforeEach(() => { vi.useRealTimers(); });

describe("Android direct alert controller", () => {
  it("keeps startup read-only and permission-denied consent fully off", async () => {
    const s = setup({ permitted: false });
    await s.controller.start();
    expect(s.runtime.requestPermission).not.toHaveBeenCalled();
    expect(s.api.updateNotificationSettings).not.toHaveBeenCalled();
    await s.controller.enable("chores");
    expect(s.runtime.requestPermission).toHaveBeenCalledOnce();
    expect(s.api.updateNotificationSettings).not.toHaveBeenCalled();
    expect(s.api.directAlertSnapshot).not.toHaveBeenCalled();
    expect(s.runtime.enable).not.toHaveBeenCalled();
    expect(s.controller.state).toMatchObject({ status: "off", hasRegistration: false });
  });

  it("enables only tapped chores consent, confirms server readback and native status", async () => {
    const s = setup();
    s.api.getNotificationSettings
      .mockResolvedValueOnce({ chores: { push_enabled: false } })
      .mockResolvedValueOnce({ chores: { push_enabled: false, native_push_enabled: true } });
    await s.controller.start();
    await s.controller.enable("chores");
    expect(s.api.updateNotificationSettings).toHaveBeenCalledWith("chores", { native_push_enabled: true });
    expect(s.api.calendarReminderPreferencesUpdate).not.toHaveBeenCalled();
    expect(s.runtime.enable).toHaveBeenCalledWith(
      "https://family.multihost.ing/chore-api", 13, 7, binding, "chores",
    );
    expect(s.runtime.status).toHaveBeenCalled();
    expect(s.controller.state).toMatchObject({ status: "enabled", hasRegistration: true });
  });

  it("enables only tapped calendar channel and preserves all other reminder choices", async () => {
    const s = setup({ modules: [chores, calendar] });
    s.setSnapshot(snapshot(["calendar"]));
    s.api.calendarReminderPreferences
      .mockResolvedValueOnce({ preferences: { version: 2, channel_states: [{ channel: "native_push", state: "disabled" }] } })
      .mockResolvedValueOnce({ preferences: { version: 3, channel_states: [{ channel: "native_push", state: "enabled" }] } });
    await s.controller.start();
    await s.controller.enable("calendar");
    expect(s.api.calendarReminderPreferencesUpdate).toHaveBeenCalledWith({
      operation_id: expect.any(String),
      expected_version: 2,
      changes: { native_push_state: "enabled" },
    });
    expect(s.api.updateNotificationSettings).not.toHaveBeenCalled();
    expect(s.runtime.enable).toHaveBeenCalledWith(
      "https://family.multihost.ing/chore-api", 13, 7, binding, "calendar",
    );
  });

  it("reports every verified leased module after enabling a second channel", async () => {
    const s = setup({ modules: [chores, calendar] });
    s.api.directAlertSnapshot
      .mockResolvedValueOnce(snapshot(["calendar"]))
      .mockResolvedValueOnce(snapshot(["calendar", "chores"]));
    s.api.calendarReminderPreferences
      .mockResolvedValueOnce({ preferences: { version: 2, channel_states: [{ channel: "native_push", state: "enabled" }] } })
      .mockResolvedValueOnce({ preferences: { version: 2, channel_states: [{ channel: "native_push", state: "enabled" }] } });
    s.api.getNotificationSettings
      .mockResolvedValueOnce({ chores: { push_enabled: false } })
      .mockResolvedValueOnce({ chores: { push_enabled: false, native_push_enabled: true } });
    await s.controller.start();
    await s.controller.enable("calendar");
    await s.controller.enable("chores");
    expect(s.controller.state).toMatchObject({
      status: "enabled",
      enabledModules: ["calendar", "chores"],
      message: "Phone reminders enabled for calendar and chores. Offline reminders use the last sync and may be late.",
    });
  });

  it("publishes verified modules after reconcile and omits them while off", async () => {
    const active = setup({
      modules: [chores, calendar],
      initialStatus: { binding, modules: ["calendar", "chores"], permitted: true },
    });
    active.setSnapshot(snapshot(["calendar", "chores"]));
    await active.controller.start();
    expect(active.controller.state).toMatchObject({
      status: "enabled",
      enabledModules: ["calendar", "chores"],
    });

    const off = setup({ modules: [chores, calendar] });
    await off.controller.start();
    expect(off.controller.state).toMatchObject({
      status: "off",
      message: "Phone reminders are off. Choose what to enable.",
    });
    expect(off.controller.state).not.toHaveProperty("enabledModules");
  });

  it("serializes taps and clears stale consent on account replacement", async () => {
    const pending = deferred<DirectAlertSnapshot>();
    const s = setup();
    s.api.getNotificationSettings.mockResolvedValue({ chores: { push_enabled: true, native_push_enabled: true } });
    s.api.directAlertSnapshot.mockReturnValue(pending.promise);
    await s.controller.start();
    const enabling = s.controller.enable("chores");
    await vi.waitFor(() => expect(s.api.directAlertSnapshot).toHaveBeenCalledOnce());
    await s.controller.enable("chores");
    s.replace();
    pending.resolve(snapshot());
    await enabling;
    expect(s.runtime.enable).not.toHaveBeenCalled();
    expect(s.runtime.disable).toHaveBeenCalled();
    expect(s.controller.state.status).toBe("signed-out");
  });

  it.each([401, 403])("revokes local consent after authenticated snapshot status %s", async (code) => {
    const s = setup({ initialStatus: { binding, modules: ["chores"], permitted: true } });
    s.api.directAlertSnapshot.mockRejectedValue(new ApiClientError(code, "private", undefined));
    await s.controller.start();
    expect(s.runtime.disable).toHaveBeenCalledOnce();
    expect(s.controller.state).toMatchObject({ status: "off", hasRegistration: false });
    expect(s.controller.state.message).not.toContain("private");
  });

  it("revokes local consent when snapshot identity changes", async () => {
    const s = setup({ initialStatus: { binding, modules: ["chores"], permitted: true } });
    s.setSnapshot({ ...snapshot(), user_id: 99 });
    await s.controller.start();
    expect(s.runtime.disable).toHaveBeenCalledOnce();
    expect(s.controller.state).toMatchObject({ status: "off", hasRegistration: false });
  });

  it("revokes all local consent when an armed module is no longer accessible", async () => {
    const s = setup({ modules: [], initialStatus: { binding, modules: ["chores"], permitted: true } });
    await s.controller.start();
    expect(s.api.directAlertSnapshot).not.toHaveBeenCalled();
    expect(s.runtime.disable).toHaveBeenCalledOnce();
  });

  it("coalesces foreground and change refreshes without overlapping sync", async () => {
    vi.useFakeTimers();
    const pending = deferred<DirectStatus>();
    const s = setup({ initialStatus: { binding, modules: ["chores"], permitted: true } });
    s.runtime.sync.mockReturnValueOnce(pending.promise);
    const starting = s.controller.start();
    await vi.waitFor(() => expect(s.runtime.sync).toHaveBeenCalledOnce());
    s.foreground();
    s.controller.refresh();
    s.controller.refresh();
    await vi.advanceTimersByTimeAsync(DIRECT_ALERT_DEBOUNCE_MS);
    expect(s.runtime.sync).toHaveBeenCalledOnce();
    pending.resolve({
      binding,
      modules: ["chores"],
      permitted: true,
      lastSyncMs: 1_730_000_000_001,
      validUntilMs: 1_730_086_400_000,
    });
    await starting;
    await vi.advanceTimersByTimeAsync(DIRECT_ALERT_DEBOUNCE_MS);
    expect(s.runtime.sync).toHaveBeenCalledTimes(2);
    s.controller.dispose();
  });

  it("consumes a cold tap only after signed-in identity and binding sync", async () => {
    const s = setup({ initialStatus: { binding, modules: ["chores"], permitted: true } });
    s.runtime.takeOpened.mockResolvedValue(true);
    await s.controller.start();
    expect(s.runtime.sync).toHaveBeenCalledOnce();
    expect(s.runtime.takeOpened).toHaveBeenCalledOnce();
    expect(s.navigate).toHaveBeenCalledWith("notifications");
  });

  it("clears a registration when sync cannot establish a current lease", async () => {
    const s = setup({ initialStatus: { binding, modules: ["chores"], permitted: true } });
    s.runtime.sync.mockResolvedValue({ binding, modules: ["chores"], permitted: true, lastSyncMs: 4, validUntilMs: 4 });
    await s.controller.start();
    expect(s.runtime.disable).toHaveBeenCalledOnce();
    expect(s.controller.state).toMatchObject({ status: "off", hasRegistration: false });
  });

  it("clears a registration when a verified nonzero lease is already expired", async () => {
    const now = 1_730_086_400_001;
    const s = setup({
      now,
      initialStatus: { binding, modules: ["chores"], permitted: true },
    });
    s.runtime.sync.mockResolvedValue({
      binding,
      modules: ["chores"],
      permitted: true,
      lastSyncMs: 1_730_000_000_001,
      validUntilMs: now - 1,
    });

    await s.controller.start();

    expect(s.runtime.disable).toHaveBeenCalledOnce();
    expect(s.controller.state).toMatchObject({ status: "off", hasRegistration: false });
  });

  it.each([
    ["chores", "unsupported"],
    ["calendar", "unsupported"],
    ["chores", "invalid"],
    ["calendar", "invalid"],
    ["chores", "changed identity"],
    ["calendar", "changed identity"],
  ] as const)(
    "does not mutate preferences or schedule %s when the snapshot is %s",
    async (moduleKey, snapshotFailure) => {
      const s = setup({ modules: [chores, calendar] });
      if (snapshotFailure === "unsupported") {
        s.api.directAlertSnapshot.mockRejectedValue(
          new ApiClientError(404, "Direct alerts are unavailable.", undefined),
        );
      } else if (snapshotFailure === "invalid") {
        s.setSnapshot({ ...snapshot(), binding: "invalid" });
      } else {
        s.setSnapshot({ ...snapshot(), user_id: 99 });
      }

      await s.controller.start();
      await s.controller.enable(moduleKey);

      expect(s.api.directAlertSnapshot).toHaveBeenCalledOnce();
      expect(s.api.updateNotificationSettings).not.toHaveBeenCalled();
      expect(s.api.calendarReminderPreferencesUpdate).not.toHaveBeenCalled();
      expect(s.runtime.enable).not.toHaveBeenCalled();
    },
  );

  it("preflights chores while consent is disabled and uses fresh post-write readbacks", async () => {
    const s = setup({ modules: [chores, calendar] });
    s.setSnapshot(snapshot([]));
    s.api.getNotificationSettings
      .mockResolvedValueOnce({ chores: { push_enabled: false, native_push_enabled: false } })
      .mockResolvedValueOnce({ chores: { push_enabled: false, native_push_enabled: true } });

    await s.controller.start();
    await s.controller.enable("chores");

    expect(s.api.directAlertSnapshot).toHaveBeenCalledOnce();
    expect(s.api.getNotificationSettings).toHaveBeenCalledTimes(2);
    expect(s.api.updateNotificationSettings).toHaveBeenCalledWith(
      "chores",
      { native_push_enabled: true },
    );
    expect(s.api.directAlertSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
      s.api.updateNotificationSettings.mock.invocationCallOrder[0],
    );
    expect(s.api.updateNotificationSettings.mock.invocationCallOrder[0]).toBeLessThan(
      s.api.getNotificationSettings.mock.invocationCallOrder[1],
    );
    expect(s.api.getNotificationSettings.mock.invocationCallOrder[1]).toBeLessThan(
      s.runtime.enable.mock.invocationCallOrder[0],
    );
    expect(s.runtime.enable).toHaveBeenCalledWith(
      "https://family.multihost.ing/chore-api", 13, 7, binding, "chores",
    );
  });

  it("preflights calendar while consent is disabled and uses fresh post-write readbacks", async () => {
    const s = setup({ modules: [chores, calendar] });
    s.setSnapshot(snapshot([]));
    s.api.calendarReminderPreferences
      .mockResolvedValueOnce({ preferences: { version: 2, channel_states: [
        { channel: "native_push", state: "disabled" },
      ] } })
      .mockResolvedValueOnce({ preferences: { version: 3, channel_states: [
        { channel: "native_push", state: "enabled" },
      ] } });

    await s.controller.start();
    await s.controller.enable("calendar");

    expect(s.api.directAlertSnapshot).toHaveBeenCalledOnce();
    expect(s.api.calendarReminderPreferences).toHaveBeenCalledTimes(2);
    expect(s.api.calendarReminderPreferencesUpdate).toHaveBeenCalledWith({
      operation_id: expect.any(String),
      expected_version: 2,
      changes: { native_push_state: "enabled" },
    });
    expect(s.api.directAlertSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
      s.api.calendarReminderPreferencesUpdate.mock.invocationCallOrder[0],
    );
    expect(s.api.calendarReminderPreferencesUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      s.api.calendarReminderPreferences.mock.invocationCallOrder[1],
    );
    expect(s.api.calendarReminderPreferences.mock.invocationCallOrder[1]).toBeLessThan(
      s.runtime.enable.mock.invocationCallOrder[0],
    );
    expect(s.runtime.enable).toHaveBeenCalledWith(
      "https://family.multihost.ing/chore-api", 13, 7, binding, "calendar",
    );
  });
});
