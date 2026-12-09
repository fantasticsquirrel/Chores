import { StrictMode, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiClientError,
  apiClient,
  type AuthSessionResponse,
  type AuthUser,
} from "../api";
import { AuthProvider } from "./AuthContext";
import { useAuth } from "./useAuth";

vi.mock("../modules/registry", () => ({
  familyModules: [
    { key: "chores", roles: ["PARENT_ADMIN", "PARENT", "CHILD"] },
    { key: "recipes", roles: ["PARENT_ADMIN", "PARENT"] },
    { key: "admin", roles: ["PARENT_ADMIN"] },
    { key: "family-tree", roles: ["PARENT_ADMIN", "PARENT"] },
  ],
}));

type ModulesResponse = Awaited<ReturnType<typeof apiClient.getMyModules>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function session(
  id = 1,
  role: AuthUser["role"] = "PARENT",
): AuthSessionResponse {
  return {
    user: {
      id,
      household_id: id,
      is_household_owner: false,
      email: `user-${id}@example.com`,
      role,
      child_id: role === "CHILD" ? id : null,
    },
    csrf_token: null,
  };
}

function modules(
  rows: ModulesResponse["modules"] = [
    { key: "chores", name: "Chores", description: "", can_manage: true },
    {
      key: "recipes",
      name: "Recipes",
      description: "",
      can_manage: false,
    },
    {
      key: "family-tree",
      name: "Family Tree",
      description: "",
      can_manage: true,
    },
  ],
): ModulesResponse {
  return { modules: rows };
}

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

async function anonymousProvider() {
  const hook = renderHook(useAuth, { wrapper });
  await waitFor(() => expect(hook.result.current.status).toBe("anonymous"));
  return hook;
}

async function authenticatedProvider() {
  vi.mocked(apiClient.getCurrentSession).mockResolvedValue(session());
  vi.mocked(apiClient.getMyModules).mockResolvedValue(modules());
  const hook = renderHook(useAuth, { wrapper });
  await waitFor(() =>
    expect(hook.result.current.status).toBe("authenticated"),
  );
  return hook;
}

describe("fail-closed browser authentication", () => {
  beforeEach(() => {
    vi.mocked(apiClient.getCurrentSession).mockRejectedValue(
      new ApiClientError(401, "Not authenticated.", {
        detail: "Not authenticated.",
      }),
    );
    vi.mocked(apiClient.getMyModules).mockResolvedValue({ modules: [] });
    vi.spyOn(apiClient, "logout").mockResolvedValue(undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it("publishes no identity or access until per-session discovery succeeds", async () => {
    const discovery = deferred<ModulesResponse>();
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue(session());
    vi.mocked(apiClient.getMyModules).mockReturnValue(discovery.promise);
    const { result } = renderHook(useAuth, { wrapper });

    await waitFor(() => expect(apiClient.getMyModules).toHaveBeenCalledOnce());
    expect(result.current.status).toBe("loading");
    expect(result.current.user).toBeNull();
    expect(result.current.moduleKeys).toEqual([]);
    expect(result.current.manageableModuleKeys).toEqual([]);

    await act(async () => discovery.resolve(modules()));
    expect(result.current.status).toBe("authenticated");
    expect(result.current.user?.id).toBe(1);
    expect(result.current.moduleKeys).toEqual([
      "chores",
      "recipes",
      "family-tree",
    ]);
    expect(result.current.manageableModuleKeys).toEqual([
      "chores",
      "family-tree",
    ]);
  });

  it("requires explicit true for manage and filters discoveries outside the user's role", async () => {
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue(
      session(2, "CHILD"),
    );
    vi.mocked(apiClient.getMyModules).mockResolvedValue(
      modules([
        { key: "chores", name: "Chores", description: "" },
        {
          key: "recipes",
          name: "Recipes",
          description: "",
          can_manage: true,
        },
        {
          key: "family-tree",
          name: "Family Tree",
          description: "",
          can_manage: true,
        },
      ]),
    );
    const { result } = renderHook(useAuth, { wrapper });

    await waitFor(() =>
      expect(result.current.status).toBe("authenticated"),
    );
    expect(result.current.moduleKeys).toEqual(["chores"]);
    expect(result.current.manageableModuleKeys).toEqual([]);
  });

  it("treats a successful empty discovery as authoritative denial", async () => {
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue(session());
    const { result } = renderHook(useAuth, { wrapper });

    await waitFor(() =>
      expect(result.current.status).toBe("authenticated"),
    );
    expect(result.current.moduleKeys).toEqual([]);
    expect(result.current.manageableModuleKeys).toEqual([]);
  });

  it("fails closed on discovery failure and retries without exposing the pending identity", async () => {
    const error = new Error("Discovery unavailable");
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue(session());
    vi.mocked(apiClient.getMyModules).mockRejectedValueOnce(error);
    const { result } = renderHook(useAuth, { wrapper });

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.user).toBeNull();
    expect(result.current.moduleKeys).toEqual([]);
    expect(result.current.manageableModuleKeys).toEqual([]);

    vi.mocked(apiClient.getMyModules).mockResolvedValue(modules());
    await act(async () => result.current.refreshModuleAccess());
    expect(apiClient.getCurrentSession).toHaveBeenCalledOnce();
    expect(result.current.status).toBe("authenticated");
    expect(result.current.user?.id).toBe(1);
  });

  it("uses anonymous only for an authoritative unauthorized response", async () => {
    const { result } = renderHook(useAuth, { wrapper });
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.user).toBeNull();

    vi.mocked(apiClient.getCurrentSession).mockRejectedValueOnce(
      new Error("Network unavailable"),
    );
    const failed = renderHook(useAuth, { wrapper });
    await waitFor(() => expect(failed.result.current.status).toBe("error"));
    expect(failed.result.current.user).toBeNull();
  });

  it("revokes old access immediately during login replacement and ignores its late discovery", async () => {
    const { result } = await authenticatedProvider();
    const old = deferred<ModulesResponse>();
    vi.mocked(apiClient.getMyModules)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ modules: [] });

    act(() => result.current.setAuthenticatedSession(session(2)));
    expect(result.current.status).toBe("loading");
    expect(result.current.user).toBeNull();
    expect(result.current.moduleKeys).toEqual([]);
    act(() => result.current.setAuthenticatedSession(session(3, "CHILD")));

    await waitFor(() =>
      expect(result.current.status).toBe("authenticated"),
    );
    await act(async () => old.resolve(modules()));
    expect(result.current.user?.id).toBe(3);
    expect(result.current.moduleKeys).toEqual([]);
  });

  it("uses a session generation when the same account is accepted twice", async () => {
    const { result } = await anonymousProvider();
    const obsolete = deferred<ModulesResponse>();
    const sameSession = session();
    vi.mocked(apiClient.getMyModules)
      .mockReturnValueOnce(obsolete.promise)
      .mockResolvedValue({ modules: [] });

    act(() => result.current.setAuthenticatedSession(sameSession));
    act(() => result.current.setAuthenticatedSession(sameSession));
    await waitFor(() =>
      expect(result.current.status).toBe("authenticated"),
    );
    await act(async () => obsolete.resolve(modules()));
    expect(result.current.moduleKeys).toEqual([]);
    expect(result.current.manageableModuleKeys).toEqual([]);
  });

  it("invalidates access while logout is pending and cannot restore it from stale work", async () => {
    const { result } = await authenticatedProvider();
    const pendingLogout = deferred<void>();
    const staleRefresh = deferred<ModulesResponse>();
    vi.mocked(apiClient.logout).mockReturnValue(pendingLogout.promise);
    vi.mocked(apiClient.getMyModules).mockReturnValue(staleRefresh.promise);
    let refresh!: Promise<void>;
    let logout!: Promise<void>;

    act(() => {
      refresh = result.current.refreshModuleAccess();
      logout = result.current.logout();
    });
    expect(result.current.status).toBe("loading");
    expect(result.current.user).toBeNull();
    expect(result.current.moduleKeys).toEqual([]);

    await act(async () => {
      staleRefresh.resolve(modules());
      pendingLogout.resolve(undefined);
      await Promise.all([refresh, logout]);
    });
    expect(result.current.status).toBe("anonymous");
    expect(result.current.moduleKeys).toEqual([]);
  });

  it("does not let late logout completion clear a replacement, including the same account", async () => {
    const { result } = await authenticatedProvider();
    const pendingLogout = deferred<void>();
    vi.mocked(apiClient.logout).mockReturnValue(pendingLogout.promise);
    let logout!: Promise<void>;

    act(() => {
      logout = result.current.logout();
    });
    vi.mocked(apiClient.getMyModules).mockResolvedValue(modules());
    act(() => result.current.setAuthenticatedSession(session()));
    await waitFor(() =>
      expect(result.current.status).toBe("authenticated"),
    );
    await act(async () => {
      pendingLogout.resolve(undefined);
      await logout;
    });
    expect(result.current.status).toBe("authenticated");
    expect(result.current.user?.id).toBe(1);
  });

  it("keeps the verified shell mounted during refresh and applies only the newest result", async () => {
    const { result } = await authenticatedProvider();
    const old = deferred<ModulesResponse>();
    const refreshBefore = result.current.refreshModuleAccess;
    vi.mocked(apiClient.getMyModules)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ modules: [] });
    let first!: Promise<void>;

    act(() => {
      first = result.current.refreshModuleAccess();
    });
    expect(result.current.status).toBe("authenticated");
    expect(result.current.moduleKeys).toContain("chores");
    await act(async () => result.current.refreshModuleAccess());
    expect(result.current.refreshModuleAccess).toBe(refreshBefore);
    expect(result.current.moduleKeys).toEqual([]);
    await act(async () => {
      old.resolve(modules());
      await first;
    });
    expect(result.current.moduleKeys).toEqual([]);
  });

  it("fails closed after a current refresh failure and recovers on retry", async () => {
    const { result } = await authenticatedProvider();
    const error = new Error("Refresh unavailable");
    vi.mocked(apiClient.getMyModules).mockRejectedValueOnce(error);

    await act(async () => {
      await expect(result.current.refreshModuleAccess()).rejects.toBe(error);
    });
    expect(result.current.status).toBe("error");
    expect(result.current.user).toBeNull();
    expect(result.current.moduleKeys).toEqual([]);

    vi.mocked(apiClient.getMyModules).mockResolvedValue(modules());
    await act(async () => result.current.refreshModuleAccess());
    expect(result.current.status).toBe("authenticated");
  });

  it("makes a refresh callback captured by an old session a no-op", async () => {
    const { result } = await authenticatedProvider();
    const oldRefresh = result.current.refreshModuleAccess;
    vi.mocked(apiClient.getMyModules).mockResolvedValue({ modules: [] });
    act(() => result.current.setAuthenticatedSession(session(2)));
    await waitFor(() =>
      expect(result.current.status).toBe("authenticated"),
    );
    const callCount = vi.mocked(apiClient.getMyModules).mock.calls.length;

    await act(async () => oldRefresh());
    expect(apiClient.getMyModules).toHaveBeenCalledTimes(callCount);
    expect(result.current.user?.id).toBe(2);
  });

  it("StrictMode replay cannot publish an obsolete bootstrap", async () => {
    const obsolete = deferred<AuthSessionResponse>();
    vi.mocked(apiClient.getCurrentSession)
      .mockReturnValueOnce(obsolete.promise)
      .mockResolvedValue(session(2, "CHILD"));
    vi.mocked(apiClient.getMyModules).mockResolvedValue(
      modules([
        {
          key: "chores",
          name: "Chores",
          description: "",
          can_manage: true,
        },
      ]),
    );
    const { result } = renderHook(useAuth, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <StrictMode>
          <AuthProvider>{children}</AuthProvider>
        </StrictMode>
      ),
    });

    await waitFor(() => expect(result.current.user?.id).toBe(2));
    await act(async () => obsolete.resolve(session(1)));
    expect(result.current.user?.id).toBe(2);
    expect(apiClient.getMyModules).toHaveBeenCalledOnce();
  });
});
