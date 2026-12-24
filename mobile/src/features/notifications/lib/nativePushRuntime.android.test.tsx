import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { AppState, PermissionsAndroid, Platform } from "react-native";

const directStatus = {
  binding: "a".repeat(64),
  modules: ["chores"],
  permitted: true,
  lastSyncMs: 10,
  validUntilMs: 20,
};
const mockNative = {
  status: jest.fn(async () => directStatus),
  enable: jest.fn(async () => directStatus),
  sync: jest.fn(async () => directStatus),
  disable: jest.fn(async () => undefined),
  takeOpened: jest.fn(async () => true),
};
const mockOptional = jest.fn((_name: string) => mockNative);

jest.mock("expo-modules-core", () => ({
  ...jest.requireActual<typeof import("expo-modules-core")>("expo-modules-core"),
  requireOptionalNativeModule: (name: string) => mockOptional(name),
}));

import { loadNativePushRuntime } from "./nativePushRuntime.android";

afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });

describe("FamilyDirectAlerts Android runtime", () => {
  it("loads only the optional direct module and forwards the exact native API", async () => {
    const runtime = await loadNativePushRuntime();
    expect(mockOptional).toHaveBeenCalledWith("FamilyDirectAlerts");
    expect(runtime).not.toBeNull();
    await expect(runtime!.status()).resolves.toEqual(directStatus);
    await runtime!.enable("https://family.multihost.ing/chore-api", 13, 7, "a".repeat(64), "chores");
    expect(mockNative.enable).toHaveBeenCalledWith(
      "https://family.multihost.ing/chore-api", 13, 7, "a".repeat(64), "chores",
    );
    await runtime!.sync();
    await runtime!.disable();
    await expect(runtime!.takeOpened()).resolves.toBe(true);
    expect(mockNative.sync).toHaveBeenCalledTimes(1);
    expect(mockNative.disable).toHaveBeenCalledTimes(1);
  });

  it("requests POST_NOTIFICATIONS only when the explicit permission method is called", async () => {
    jest.spyOn(Platform, "Version", "get").mockReturnValue(33);
    const request = jest.spyOn(PermissionsAndroid, "request").mockResolvedValue(PermissionsAndroid.RESULTS.DENIED);
    const runtime = await loadNativePushRuntime();
    await runtime!.status();
    expect(request).not.toHaveBeenCalled();
    await expect(runtime!.requestPermission()).resolves.toBe(false);
    expect(request).toHaveBeenCalledWith(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  });

  it("reports foreground transitions without performing native network work", async () => {
    const listener = { remove: jest.fn() };
    let change: ((state: string) => void) | undefined;
    jest.spyOn(AppState, "addEventListener").mockImplementation((_, callback) => {
      change = callback as (state: string) => void;
      return listener;
    });
    const runtime = await loadNativePushRuntime();
    const foreground = jest.fn();
    const background = jest.fn();
    const stop = runtime!.listen(foreground, background);
    change?.("background");
    change?.("active");
    expect(background).toHaveBeenCalledTimes(1);
    expect(foreground).toHaveBeenCalledTimes(1);
    expect(mockNative.sync).not.toHaveBeenCalled();
    stop();
    expect(listener.remove).toHaveBeenCalledTimes(1);
  });
});
