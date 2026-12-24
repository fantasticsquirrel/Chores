import { describe, expect, it, vi } from "vitest";

import { ApiClient } from "./client";

describe("direct alert snapshot transport", () => {
  it("uses the authenticated relative snapshot endpoint without query or write headers", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ version: 1 }), {
      headers: { "Content-Type": "application/json" },
    }));
    const api = new ApiClient({ baseUrl: "https://family.multihost.ing/chore-api", fetchImpl });
    await api.directAlertSnapshot();
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://family.multihost.ing/chore-api/push/direct/snapshot",
      expect.objectContaining({ method: "GET", credentials: "include" }),
    );
    const [, init] = fetchImpl.mock.calls[0];
    expect(init?.headers).toEqual({ Accept: "application/json" });
  });

  it("signals successful alert-affecting writes through one central subscription", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      settings: { push_enabled: false, native_push_enabled: true },
    }), { headers: { "Content-Type": "application/json" } }));
    const api = new ApiClient({ baseUrl: "https://family.multihost.ing/chore-api", fetchImpl });
    const changed = vi.fn();
    const remove = api.subscribeDirectAlertChanges(changed);
    await api.updateNotificationSettings("chores", { native_push_enabled: true });
    expect(changed).toHaveBeenCalledOnce();
    remove();
    await api.updateNotificationSettings("chores", { native_push_enabled: true });
    expect(changed).toHaveBeenCalledOnce();
  });
});
