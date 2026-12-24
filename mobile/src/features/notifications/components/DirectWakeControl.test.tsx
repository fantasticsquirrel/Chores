import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";

import type { AuthSessionResponse } from "../../../api/models";
import type { DirectWakeState } from "../lib/directWakeController";
import { DirectWakeControl } from "./DirectWakeControl";

const session: AuthSessionResponse = {
  user: { id: 1, household_id: 2, email: "parent@example.test", role: "PARENT", is_household_owner: false },
  csrf_token: "csrf",
};

const mockStart = jest.fn<() => Promise<void>>().mockResolvedValue();
const mockDispose = jest.fn();
const mockEnable = jest.fn<() => Promise<void>>().mockResolvedValue();
const mockDisable = jest.fn<() => Promise<void>>().mockResolvedValue();
let mockState: DirectWakeState = { visible: true, status: "off", busy: false, message: "Faster syncing is off." };

jest.mock("../lib/directWakeController", () => ({
  DirectWakeController: class {
    start = mockStart; dispose = mockDispose; enable = mockEnable; disable = mockDisable;
    get state() { return mockState; }
    constructor(options: { onState: (next: typeof mockState) => void }) { queueMicrotask(() => options.onState(mockState)); }
  },
}));
jest.mock("../lib/unifiedWakeRuntime", () => ({
  loadUnifiedWakeRuntime: jest.fn(async () => ({})),
}));

afterEach(() => { jest.clearAllMocks(); mockState = { visible: true, status: "off", busy: false, message: "Faster syncing is off." }; });

describe("DirectWakeControl", () => {
  it("renders nothing while device direct alerts are disabled", () => {
    const view = render(<DirectWakeControl session={session} enabled={false} api={{} as never} />);
    expect(view.toJSON()).toBeNull();
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("offers explicit opt-in and never starts registration on mount", async () => {
    const view = render(<DirectWakeControl session={session} enabled api={{} as never} />);
    await waitFor(() => expect(view.getByText("Faster syncing is off.")).toBeTruthy());
    expect(mockEnable).not.toHaveBeenCalled();
    fireEvent.press(view.getByText("Enable faster syncing"));
    expect(mockEnable).toHaveBeenCalledTimes(1);
  });

  it("offers local/server disable for an active registration", async () => {
    mockState = { visible: true, status: "on", busy: false, message: "Faster syncing is on while online." };
    const view = render(<DirectWakeControl session={session} enabled api={{} as never} />);
    await waitFor(() => expect(view.getByText("Disable faster syncing")).toBeTruthy());
    fireEvent.press(view.getByText("Disable faster syncing"));
    expect(mockDisable).toHaveBeenCalledTimes(1);
  });
});
