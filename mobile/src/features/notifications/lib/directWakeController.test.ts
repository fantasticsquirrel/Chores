import { describe, expect, it, vi } from "vitest";

import type { AuthSessionResponse } from "../../../api/models";
import { DirectWakeController, type DirectWakeApi, type DirectWakeNativeStatus } from "./directWakeController";

const session: AuthSessionResponse = {
  user: { id: 11, household_id: 7, email: "parent@example.test", role: "PARENT", is_household_owner: false },
  csrf_token: "csrf",
};
const registration = {
  endpoint: "https://push.example/upAb3dE5fG7hJ9?up=1",
  p256dh: "public-key",
  auth: "public-auth-secret",
  binding: "a".repeat(64),
  modules: ["calendar"] as const,
};

function setup(overrides: { enabled?: boolean; origin?: string | null; supported?: boolean } = {}) {
  let generation = 3;
  const api = {
    get authenticationGeneration() { return generation; },
    withAuthentication: vi.fn(async (_generation: number, operation: () => Promise<unknown>, current: () => boolean) => {
      if (!current()) throw new Error("cancelled");
      const value = await operation();
      if (!current()) throw new Error("cancelled");
      return value;
    }),
    subscribeAuthentication: vi.fn<(listener: () => void) => () => void>(() => () => undefined),
    directWakeStatus: vi.fn(async () => ({ origin: overrides.origin === undefined ? "https://push.example" : overrides.origin, registered: false })),
    registerDirectWake: vi.fn(async () => ({ origin: "https://push.example", registered: true })),
    deleteDirectWake: vi.fn(async () => undefined),
  };
  const native = {
    status: vi.fn<() => Promise<DirectWakeNativeStatus>>(async () => ({ supported: overrides.supported ?? true, active: false, binding: null })),
    pendingRegistration: vi.fn(async () => null),
    enable: vi.fn(async () => registration),
    confirm: vi.fn(async () => undefined),
    disable: vi.fn<() => Promise<void>>(async () => undefined),
    addRegistrationListener: vi.fn<(listener: (value: typeof registration) => void) => () => void>(() => () => undefined),
  };
  const states: unknown[] = [];
  const controller = new DirectWakeController({ api: api as unknown as DirectWakeApi, native, session, enabled: overrides.enabled ?? true, onState: state => states.push(state) });
  return { api, native, states, controller, invalidate: () => { generation += 1; } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("DirectWakeController", () => {
  it("does nothing when core direct alerts are not registered", async () => {
    const { api, native, controller } = setup({ enabled: false });
    await controller.start();
    expect(native.status).not.toHaveBeenCalled();
    expect(api.directWakeStatus).not.toHaveBeenCalled();
    expect(controller.state.visible).toBe(false);
  });

  it("stays hidden without Android support or a trusted configured origin", async () => {
    const unsupported = setup({ supported: false });
    await unsupported.controller.start();
    expect(unsupported.api.directWakeStatus).not.toHaveBeenCalled();

    const unconfigured = setup({ origin: null });
    await unconfigured.controller.start();
    expect(unconfigured.controller.state.visible).toBe(false);
    expect(unconfigured.native.enable).not.toHaveBeenCalled();
  });

  it("does not report an active registration with an invalid native binding", async () => {
    const current = setup();
    current.native.status.mockResolvedValue({ supported: true, active: true, binding: "not-a-binding" });
    current.api.directWakeStatus.mockResolvedValue({ origin: "https://push.example", registered: true });
    await current.controller.start();
    expect(current.controller.state).toMatchObject({ visible: true, status: "off" });
  });

  it("publishes public registration data only after an explicit enable", async () => {
    const { api, native, controller, states } = setup();
    await controller.start();
    expect(native.enable).not.toHaveBeenCalled();

    await controller.enable();

    expect(native.enable).toHaveBeenCalledWith("https://push.example");
    expect(api.registerDirectWake).toHaveBeenCalledWith(registration);
    expect(native.confirm).toHaveBeenCalledWith(registration.endpoint, registration.binding);
    expect(JSON.stringify(states)).not.toContain(registration.endpoint);
    expect(JSON.stringify(states)).not.toContain(registration.auth);
    expect(controller.state.status).toBe("on");
  });

  it("deduplicates the endpoint callback that resolves explicit registration", async () => {
    const { api, native, controller } = setup();
    await controller.start();
    const listener = native.addRegistrationListener.mock.calls[0][0];
    native.enable.mockImplementationOnce(async () => {
      listener(registration);
      return registration;
    });

    await controller.enable();

    expect(api.registerDirectWake).toHaveBeenCalledTimes(1);
    expect(native.confirm).toHaveBeenCalledTimes(1);
  });

  it("turns local wake off first even when server deletion is offline", async () => {
    const { api, native, controller } = setup();
    api.deleteDirectWake.mockRejectedValueOnce(new Error("offline private detail"));
    await controller.start();
    await controller.disable();
    expect(native.disable.mock.invocationCallOrder[0]).toBeLessThan(api.deleteDirectWake.mock.invocationCallOrder[0]);
    expect(controller.state.status).toBe("off");
    expect(controller.state.message).not.toContain("private detail");
  });

  it("invalidates local consent immediately on authentication replacement", async () => {
    const { api, native, controller } = setup();
    await controller.start();
    const listener = api.subscribeAuthentication.mock.calls[0][0];
    listener();
    await Promise.resolve();
    expect(native.disable).toHaveBeenCalled();
    expect(api.deleteDirectWake).not.toHaveBeenCalled();
    expect(controller.state.visible).toBe(false);
  });

  it("pins authentication before the first awaited check", async () => {
    const current = setup();
    const status = deferred<DirectWakeNativeStatus>();
    current.native.status.mockReturnValueOnce(status.promise);

    const starting = current.controller.start();
    current.invalidate();
    status.resolve({ supported: true, active: false, binding: null });
    await starting;

    expect(current.api.directWakeStatus).not.toHaveBeenCalled();
    expect(current.api.subscribeAuthentication).not.toHaveBeenCalled();
  });

  it("does not let a stale failed enable disable a replacement binding", async () => {
    const current = setup();
    await current.controller.start();
    const enabling = deferred<typeof registration>();
    current.native.enable.mockReturnValueOnce(enabling.promise);
    const listener = current.native.addRegistrationListener.mock.calls[0][0];
    const newer = { ...registration, endpoint: "https://push.example/upZy9xW8vU7tS6?up=1", binding: "b".repeat(64) };

    const attempt = current.controller.enable();
    listener(newer);
    await Promise.resolve();
    enabling.reject(new Error("old account failure containing endpoint and secret"));
    await attempt;

    expect(current.native.disable).not.toHaveBeenCalled();
    expect(current.native.confirm).toHaveBeenCalledWith(newer.endpoint, newer.binding);
    expect(JSON.stringify(current.states)).not.toContain("endpoint");
    expect(JSON.stringify(current.states)).not.toContain(registration.auth);
  });

  it("cancels an old registration receipt when a newer registration rotates in", async () => {
    const current = setup();
    await current.controller.start();
    const firstResponse = deferred<{ origin: string; registered: boolean }>();
    current.api.registerDirectWake.mockReturnValueOnce(firstResponse.promise);
    const listener = current.native.addRegistrationListener.mock.calls[0][0];
    const newer = { ...registration, endpoint: "https://push.example/upZy9xW8vU7tS6?up=1", binding: "b".repeat(64) };

    listener(registration);
    await Promise.resolve();
    listener(newer);
    firstResponse.resolve({ origin: "https://push.example", registered: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(current.native.confirm).not.toHaveBeenCalledWith(registration.endpoint, registration.binding);
  });

  it("does not confirm or delete after disposal or authentication replacement during awaits", async () => {
    const publishing = setup();
    await publishing.controller.start();
    const response = deferred<{ origin: string; registered: boolean }>();
    publishing.api.registerDirectWake.mockReturnValueOnce(response.promise);
    const listener = publishing.native.addRegistrationListener.mock.calls[0][0];
    listener(registration);
    await Promise.resolve();
    publishing.controller.dispose();
    response.resolve({ origin: "https://push.example", registered: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(publishing.native.confirm).not.toHaveBeenCalled();

    const disabling = setup();
    await disabling.controller.start();
    const localDisable = deferred<void>();
    disabling.native.disable.mockReturnValueOnce(localDisable.promise);
    const turnOff = disabling.controller.disable();
    disabling.invalidate();
    localDisable.resolve();
    await turnOff;
    expect(disabling.api.deleteDirectWake).not.toHaveBeenCalled();
  });

  it("reports an error and keeps the server binding when native disable fails", async () => {
    const current = setup();
    await current.controller.start();
    current.native.disable.mockRejectedValueOnce(new Error(`private ${registration.endpoint} ${registration.auth}`));

    await current.controller.disable();

    expect(current.controller.state).toMatchObject({ status: "error", busy: false });
    expect(current.api.deleteDirectWake).not.toHaveBeenCalled();
    expect(JSON.stringify(current.states)).not.toContain(registration.endpoint);
    expect(JSON.stringify(current.states)).not.toContain(registration.auth);
  });

  it("ignores registration receipts while local disable is in progress", async () => {
    const current = setup();
    await current.controller.start();
    const localDisable = deferred<void>();
    current.native.disable.mockReturnValueOnce(localDisable.promise);
    const listener = current.native.addRegistrationListener.mock.calls[0][0];

    const turnOff = current.controller.disable();
    listener(registration);
    localDisable.resolve();
    await turnOff;

    expect(current.api.registerDirectWake).not.toHaveBeenCalled();
    expect(current.api.deleteDirectWake).toHaveBeenCalledTimes(1);
    expect(current.controller.state.status).toBe("off");
  });

  it("accepts only canonical private unified-push origins and endpoint shapes", async () => {
    for (const origin of ["https://ntfy.sh", "https://push.example:443", "https://PUSH.example", "https://push.example/path"]) {
      const current = setup({ origin });
      await current.controller.start();
      expect(current.controller.state.visible).toBe(false);
    }

    const current = setup();
    await current.controller.start();
    current.native.enable.mockResolvedValueOnce({ ...registration, endpoint: "https://push.example/not-a-topic" });
    await current.controller.enable();
    expect(current.api.registerDirectWake).not.toHaveBeenCalled();
  });
});
