import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { apiClient } from "../api/client";
import type { FamilyModule } from "../api/models";
import { useModules } from "./useModules";
const old: FamilyModule[] = [
  { key: "chores", name: "Chores", description: "", can_manage: true },
];
const next: FamilyModule[] = [
  { key: "recipes", name: "Recipes", description: "", can_manage: false },
];
const calendar: FamilyModule = {
  key: "calendar",
  name: "Calendar",
  description: "",
  can_manage: true,
};
afterEach(() => {
  jest.restoreAllMocks();
});
describe("module cache request ownership", () => {
  it("does not restore grants after the authenticated cache is cleared", async () => {
    let release!: (value: { modules: FamilyModule[] }) => void;
    const pending = new Promise<{ modules: FamilyModule[] }>((resolve) => {
      release = resolve;
    });
    jest.spyOn(apiClient, "getMyModules").mockReturnValue(pending);
    const { result } = renderHook(() => useModules());
    let load!: Promise<FamilyModule[]>;
    act(() => {
      load = result.current.loadModules();
    });
    act(() => {
      result.current.setModules([]);
    });
    await act(async () => {
      release({ modules: old });
      await load;
    });
    expect(result.current.modules).toEqual([]);
  });
  it("keeps newer grants when an older refresh completes later", async () => {
    let release!: (value: { modules: FamilyModule[] }) => void;
    const pending = new Promise<{ modules: FamilyModule[] }>((resolve) => {
      release = resolve;
    });
    jest
      .spyOn(apiClient, "getMyModules")
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ modules: next });
    const { result } = renderHook(() => useModules());
    let load!: Promise<FamilyModule[]>;
    act(() => {
      load = result.current.loadModules();
    });
    await act(async () => {
      await result.current.loadModules();
    });
    await act(async () => {
      release({ modules: old });
      await load;
    });
    expect(result.current.modules).toEqual(next);
  });
  it("removes retained Calendar authority when the latest discovery rejects and preserves the rejection", async () => {
    const error = new Error("Calendar discovery unavailable");
    jest.spyOn(apiClient, "getMyModules").mockRejectedValue(error);
    const { result } = renderHook(() => useModules());
    act(() => {
      result.current.setModules([...old, calendar, next[0]]);
    });
    let rejection: unknown;
    await act(async () => {
      try {
        await result.current.loadModules();
      } catch (caught) {
        rejection = caught;
      }
    });
    expect(rejection).toBe(error);
    expect(result.current.modules).toEqual([...old, next[0]]);
  });
  it("does not let an old rejection remove Calendar from a later successful discovery", async () => {
    let reject!: (error: unknown) => void;
    const pending = new Promise<{ modules: FamilyModule[] }>(
      (_resolve, rejectPromise) => {
        reject = rejectPromise;
      },
    );
    jest
      .spyOn(apiClient, "getMyModules")
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ modules: [calendar, next[0]] });
    const { result } = renderHook(() => useModules());
    let oldLoad!: Promise<FamilyModule[]>;
    act(() => {
      oldLoad = result.current.loadModules();
    });
    await act(async () => {
      await result.current.loadModules();
    });
    const error = new Error("Old discovery failed");
    let rejection: unknown;
    await act(async () => {
      reject(error);
      try {
        await oldLoad;
      } catch (caught) {
        rejection = caught;
      }
    });
    expect(rejection).toBe(error);
    expect(result.current.modules).toEqual([calendar, next[0]]);
  });
  it("restores Calendar when retry succeeds after the newest rejection", async () => {
    const error = new Error("Temporary discovery failure");
    jest
      .spyOn(apiClient, "getMyModules")
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ modules: [calendar] });
    const { result } = renderHook(() => useModules());
    act(() => {
      result.current.setModules([calendar]);
    });
    await act(async () => {
      await expect(result.current.loadModules()).rejects.toBe(error);
    });
    expect(result.current.modules).toEqual([]);
    await act(async () => {
      await result.current.loadModules();
    });
    expect(result.current.modules).toEqual([calendar]);
  });
});
