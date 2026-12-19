import { act, renderHook, waitFor } from "@testing-library/react";

import { apiClient, type HouseholdModuleAccess } from "../../../api";
import { useHouseholdModules } from "./useHouseholdModules";

const choresModule: HouseholdModuleAccess = {
  key: "chores",
  name: "Chores",
  description: "Chore tracking",
  enabled: true,
  can_disable: true,
};

const pilotLockedCalendar: HouseholdModuleAccess = {
  key: "calendar",
  name: "Calendar",
  description: "Family scheduling",
  enabled: false,
  can_manage: true,
  can_disable: true,
};

describe("useHouseholdModules", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves the household toggle and refreshes user and navigation access", async () => {
    vi.spyOn(apiClient, "listHouseholdModules").mockResolvedValue([
      choresModule,
    ]);
    const setHouseholdModule = vi
      .spyOn(apiClient, "setHouseholdModuleAccess")
      .mockResolvedValue({ ...choresModule, enabled: false });
    const refreshUsers = vi.fn();
    const refreshModuleAccess = vi.fn(async () => undefined);
    const { result } = renderHook(() =>
      useHouseholdModules({ refreshModuleAccess, refreshUsers }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.toggleModule(choresModule));

    expect(setHouseholdModule).toHaveBeenCalledWith("chores", {
      enabled: false,
    });
    expect(refreshUsers).toHaveBeenCalledOnce();
    expect(refreshModuleAccess).toHaveBeenCalledOnce();
    expect(result.current.modules[0]?.enabled).toBe(false);
    expect(result.current.actionMessage).toBe(
      "Chores is now disabled for the whole household.",
    );
    expect(result.current.pendingKey).toBeNull();
  });

  it("does not attempt platform-owner-only Calendar pilot activation", async () => {
    vi.spyOn(apiClient, "listHouseholdModules").mockResolvedValue([
      pilotLockedCalendar,
    ]);
    const setHouseholdModule = vi.spyOn(apiClient, "setHouseholdModuleAccess");
    const { result } = renderHook(() =>
      useHouseholdModules({
        refreshModuleAccess: vi.fn(async () => undefined),
        refreshUsers: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.toggleModule(pilotLockedCalendar));

    expect(setHouseholdModule).not.toHaveBeenCalled();
    expect(result.current.actionError).toBeNull();
    expect(result.current.actionMessage).toBeNull();
  });

  it("keeps an active Calendar available to turn off", async () => {
    const activeCalendar = {
      ...pilotLockedCalendar,
      enabled: true,
      can_manage: true,
      can_disable: true,
    };
    vi.spyOn(apiClient, "listHouseholdModules").mockResolvedValue([
      activeCalendar,
    ]);
    const setHouseholdModule = vi
      .spyOn(apiClient, "setHouseholdModuleAccess")
      .mockResolvedValue({ ...activeCalendar, enabled: false });
    const { result } = renderHook(() =>
      useHouseholdModules({
        refreshModuleAccess: vi.fn(async () => undefined),
        refreshUsers: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.toggleModule(activeCalendar));

    expect(setHouseholdModule).toHaveBeenCalledWith("calendar", {
      enabled: false,
    });
  });

  it("does not apply the Calendar pilot guard to other modules", async () => {
    const inactiveChores = {
      ...choresModule,
      enabled: false,
      can_manage: false,
    };
    vi.spyOn(apiClient, "listHouseholdModules").mockResolvedValue([
      inactiveChores,
    ]);
    const setHouseholdModule = vi
      .spyOn(apiClient, "setHouseholdModuleAccess")
      .mockResolvedValue({ ...inactiveChores, enabled: true });
    const { result } = renderHook(() =>
      useHouseholdModules({
        refreshModuleAccess: vi.fn(async () => undefined),
        refreshUsers: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.toggleModule(inactiveChores));

    expect(setHouseholdModule).toHaveBeenCalledWith("chores", {
      enabled: true,
    });
  });
});
