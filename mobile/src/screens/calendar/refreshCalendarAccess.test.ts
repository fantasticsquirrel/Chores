import { afterEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "../../api/client";
import type { FamilyModule } from "../../api/models";
import { refreshCalendarAccess } from "./refreshCalendarAccess";

const calendar: FamilyModule = {
  key: "calendar",
  name: "Calendar",
  description: "Calendar",
  can_manage: true,
};

afterEach(() => vi.restoreAllMocks());

describe("refreshCalendarAccess", () => {
  it("uses one safe discovery read and leaves the global loader untouched on success", async () => {
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [calendar],
    });
    const synchronizeLoss = vi.fn(async () => [calendar]);

    await expect(refreshCalendarAccess(true, synchronizeLoss)).resolves.toEqual(
      [calendar],
    );
    expect(apiClient.getMyModules).toHaveBeenCalledTimes(1);
    expect(synchronizeLoss).not.toHaveBeenCalled();
  });

  it("fails closed and synchronizes the global loader after manage-grant loss", async () => {
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [{ ...calendar, can_manage: false }],
    });
    const synchronizeLoss = vi.fn(async () => [
      { ...calendar, can_manage: false },
    ]);

    await expect(refreshCalendarAccess(true, synchronizeLoss)).resolves.toEqual(
      [],
    );
    expect(synchronizeLoss).toHaveBeenCalledTimes(1);
  });

  it("does not invoke the global loader when safe discovery fails transiently", async () => {
    vi.spyOn(apiClient, "getMyModules").mockRejectedValue(new Error("offline"));
    const synchronizeLoss = vi.fn(async () => [calendar]);

    await expect(refreshCalendarAccess(true, synchronizeLoss)).rejects.toThrow(
      "offline",
    );
    expect(synchronizeLoss).not.toHaveBeenCalled();
  });
});
