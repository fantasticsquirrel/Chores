import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import type { AuthSessionResponse, FamilyModule } from "../../../api/models";
import type { NativePushBinding } from "./useNativePush";

const mockDisable = jest.fn<() => Promise<void>>().mockResolvedValue();
const mockWakeDisable = jest.fn<() => Promise<void>>().mockResolvedValue();
const mockRuntime = { disable: mockDisable };
const mockLoadRuntime = jest.fn(async () => mockRuntime);
const mockStart = jest.fn<() => Promise<void>>().mockResolvedValue();
const mockDispose = jest.fn();
const mockRefresh = jest.fn();
const mockInstances: unknown[] = [];

jest.mock("./nativePushRuntime.android", () => ({
  loadNativePushRuntime: () => mockLoadRuntime(),
}));
jest.mock("./directAlertController", () => ({
  DirectAlertController: class {
    start = mockStart;
    dispose = mockDispose;
    refresh = mockRefresh;
    enable = jest.fn();
    disable = jest.fn();
    constructor(options: unknown) { mockInstances.push(options); }
  },
}));
jest.mock("./unifiedWakeRuntime", () => ({
  loadUnifiedWakeRuntime: () => ({ disable: mockWakeDisable }),
}));

import { useNativePush } from "./useNativePush.android";

const session: AuthSessionResponse = {
  user: { id: 1, household_id: 2, role: "PARENT", email: "test@example.test", is_household_owner: false },
};

afterEach(() => {
  jest.clearAllMocks();
  mockInstances.length = 0;
});

describe("Android shell direct-alert lifetime", () => {
  it("does not clear consent during cold bootstrap, then clears once signed-out is confirmed", async () => {
    const initialProps: { bootstrapping: boolean } = { bootstrapping: true };
    const view = renderHook<NativePushBinding, { bootstrapping: boolean }>(
      ({ bootstrapping }) => useNativePush(null, [], jest.fn(), bootstrapping),
      { initialProps },
    );
    await act(async () => undefined);
    expect(mockLoadRuntime).not.toHaveBeenCalled();
    view.rerender({ bootstrapping: false });
    await waitFor(() => expect(mockDisable).toHaveBeenCalledTimes(1));
    expect(mockWakeDisable).toHaveBeenCalledTimes(1);
  });

  it("starts one signed-in controller and refreshes it when module access changes", async () => {
    const initialProps: { modules: FamilyModule[] } = { modules: [] };
    const view = renderHook<NativePushBinding, { modules: FamilyModule[] }>(
      ({ modules }) => useNativePush(session, modules, jest.fn(), false),
      { initialProps },
    );
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    view.rerender({ modules: [{ key: "chores", name: "Chores", description: "" }] });
    expect(mockRefresh).toHaveBeenCalled();
    view.unmount();
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
});
