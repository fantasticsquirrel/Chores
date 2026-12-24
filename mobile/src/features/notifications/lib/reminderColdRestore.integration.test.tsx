import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";

import { ApiClientError, apiClient } from "../../../api/client";
import type {
  AuthSessionResponse,
  DirectAlertSnapshot,
  FamilyModule,
} from "../../../api/models";
import type { DirectAlertRuntime, DirectStatus } from "./directAlertController";

const mockBinding = "a".repeat(64);
const replacementBinding = "b".repeat(64);
const newerReplacementBinding = "c".repeat(64);
const mockArmedStatus: DirectStatus = {
  binding: mockBinding,
  modules: ["chores"],
  permitted: true,
  lastSyncMs: 0,
  validUntilMs: 0,
};
const mockOffStatus: DirectStatus = {
  binding: null,
  modules: [],
  permitted: true,
  lastSyncMs: 0,
  validUntilMs: 0,
};
let mockCurrentStatus = mockArmedStatus;
let mockNativeWakeBinding: string | null = mockBinding;
const mockDirectDisable = jest.fn<() => Promise<void>>();
const mockDirectRuntime = {
  status: jest.fn(async () => copyStatus(mockCurrentStatus)),
  enable: jest.fn(async () => copyStatus(mockCurrentStatus)),
  sync: jest.fn(async () => copyStatus(mockCurrentStatus)),
  disable: mockDirectDisable,
  takeOpened: jest.fn(async () => false),
  requestPermission: jest.fn(async () => true),
  isActive: jest.fn(() => true),
  listen: jest.fn(() => jest.fn()),
} satisfies DirectAlertRuntime;
const mockLoadDirectRuntime =
  jest.fn<() => Promise<DirectAlertRuntime | null>>();
const mockWakeDisable = jest.fn<() => Promise<void>>();

jest.mock("./nativePushRuntime.android", () => ({
  loadNativePushRuntime: () => mockLoadDirectRuntime(),
}));
jest.mock("./unifiedWakeRuntime", () => ({
  loadUnifiedWakeRuntime: () => ({ disable: mockWakeDisable }),
}));

import { useModules } from "../../../hooks/useModules";
import { nativePushOwnerPending } from "../../../hooks/reminderSessionLifecycle";
import { useSessionBootstrap } from "../../../hooks/useSessionBootstrap";
import { useNativePush } from "./useNativePush.android";

const chores: FamilyModule = {
  key: "chores",
  name: "Chores",
  description: "",
  can_manage: true,
};
const restoredSession: AuthSessionResponse = {
  csrf_token: "restored-csrf",
  user: {
    id: 13,
    household_id: 7,
    role: "PARENT",
    email: "parent@example.test",
    is_household_owner: false,
  },
};
const replacementSession: AuthSessionResponse = {
  ...restoredSession,
  csrf_token: "replacement-csrf",
  user: {
    ...restoredSession.user,
    id: 14,
    email: "replacement@example.test",
  },
};
const sameParentReplacementSession: AuthSessionResponse = {
  ...restoredSession,
  csrf_token: "fresh-parent-csrf",
};
const childReplacementSession: AuthSessionResponse = {
  csrf_token: "fresh-child-csrf",
  user: {
    id: 21,
    household_id: restoredSession.user.household_id,
    role: "CHILD",
    child_id: 31,
    email: "child@example.test",
    is_household_owner: false,
  },
};
let mockSnapshotActor = restoredSession;
let mockSnapshotBinding = mockBinding;

beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "android");
  const now = Date.now();
  mockCurrentStatus = {
    ...mockArmedStatus,
    modules: [...mockArmedStatus.modules],
    lastSyncMs: now - 1_000,
    validUntilMs: now + 86_400_000,
  };
  mockNativeWakeBinding = mockBinding;
  mockSnapshotActor = restoredSession;
  mockSnapshotBinding = mockBinding;
  mockDirectDisable.mockReset().mockImplementation(() => {
    atomicallyPurgeNativeOwnership();
    return Promise.resolve();
  });
  mockLoadDirectRuntime.mockReset().mockResolvedValue(mockDirectRuntime);
  mockWakeDisable.mockReset().mockImplementation(() => {
    mockNativeWakeBinding = null;
    return Promise.resolve();
  });
  jest
    .spyOn(apiClient, "directAlertSnapshot")
    .mockImplementation(async () =>
      directSnapshot(mockSnapshotActor, mockSnapshotBinding),
    );
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe("Android reminder cold restore lifecycle", () => {
  it("preserves the offline lease on session transport failure and recovers the same session after a remount retry", async () => {
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockRejectedValueOnce(new Error("request timed out"))
      .mockResolvedValueOnce(restoredSession);
    jest
      .spyOn(apiClient, "getMyModules")
      .mockResolvedValue({ modules: [chores] });

    const failedRestore = renderHook(useAppShellReminderLifecycle);

    await waitFor(() =>
      expect(failedRestore.result.current.auth.bootstrapping).toBe(false),
    );

    expect(failedRestore.result.current.auth.session).toBeNull();
    expect(failedRestore.result.current.auth.sessionResolution).toBe(
      "indeterminate",
    );
    expect(failedRestore.result.current.modules).toEqual([]);
    expect(mockDirectRuntime.disable).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
    expect(mockDirectRuntime.status).not.toHaveBeenCalled();
    expect(mockDirectRuntime.sync).not.toHaveBeenCalled();
    expect(mockDirectRuntime.requestPermission).not.toHaveBeenCalled();
    expect(mockDirectRuntime.enable).not.toHaveBeenCalled();

    failedRestore.unmount();
    const recoveredRestore = renderHook(useAppShellReminderLifecycle);

    await waitFor(() =>
      expect(mockDirectRuntime.sync).toHaveBeenCalledTimes(1),
    );
    expect(recoveredRestore.result.current.auth.session).toEqual(
      restoredSession,
    );
    expect(recoveredRestore.result.current.modules).toEqual([chores]);
    expect(mockDirectRuntime.disable).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
    expect(mockDirectRuntime.requestPermission).not.toHaveBeenCalled();
    expect(mockDirectRuntime.enable).not.toHaveBeenCalled();
  });

  it("keeps grants fail-closed without clearing native state when initial grant discovery fails", async () => {
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockResolvedValue(restoredSession);
    jest
      .spyOn(apiClient, "getMyModules")
      .mockRejectedValueOnce(new ApiClientError(503, "Unavailable", undefined))
      .mockResolvedValue({ modules: [chores] });

    const view = renderHook(useAppShellReminderLifecycle);

    await waitFor(() =>
      expect(view.result.current.auth.bootstrapping).toBe(false),
    );
    expect(view.result.current.auth.session).toEqual(restoredSession);
    expect(view.result.current.modules).toEqual([]);
    expect(view.result.current.modulesResolved).toBe(false);
    expect(mockDirectRuntime.disable).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
    expect(mockDirectRuntime.status).not.toHaveBeenCalled();
    expect(mockDirectRuntime.sync).not.toHaveBeenCalled();

    await act(async () => {
      await view.result.current.loadModules();
    });

    await waitFor(() =>
      expect(mockDirectRuntime.sync).toHaveBeenCalledTimes(1),
    );
    expect(view.result.current.modules).toEqual([chores]);
    expect(view.result.current.modulesResolved).toBe(true);
    expect(mockDirectRuntime.disable).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
    expect(mockDirectRuntime.requestPermission).not.toHaveBeenCalled();
    expect(mockDirectRuntime.enable).not.toHaveBeenCalled();
  });

  it.each([401, 403])(
    "clears direct delivery and wake when session restore confirms status %s",
    async (status) => {
      jest
        .spyOn(apiClient, "getCurrentSession")
        .mockRejectedValue(new ApiClientError(status, "Denied", undefined));

      const view = renderHook(useAppShellReminderLifecycle);

      await waitFor(() =>
        expect(view.result.current.auth.sessionResolution).toBe("anonymous"),
      );
      await waitFor(() => expect(mockDirectRuntime.disable).toHaveBeenCalled());
      expect(mockWakeDisable).toHaveBeenCalled();
      expect(mockDirectRuntime.status).not.toHaveBeenCalled();
      expect(mockDirectRuntime.sync).not.toHaveBeenCalled();
    },
  );

  it.each([401, 403])(
    "clears direct delivery and wake when initial grant discovery confirms status %s",
    async (status) => {
      jest
        .spyOn(apiClient, "getCurrentSession")
        .mockResolvedValue(restoredSession);
      jest
        .spyOn(apiClient, "getMyModules")
        .mockRejectedValue(new ApiClientError(status, "Denied", undefined));

      const view = renderHook(useAppShellReminderLifecycle);

      await waitFor(() =>
        expect(view.result.current.auth.sessionResolution).toBe("anonymous"),
      );
      await waitFor(() => expect(mockDirectRuntime.disable).toHaveBeenCalled());
      expect(view.result.current.auth.session).toBeNull();
      expect(view.result.current.modules).toEqual([]);
      expect(mockWakeDisable).toHaveBeenCalled();
      expect(mockDirectRuntime.status).not.toHaveBeenCalled();
      expect(mockDirectRuntime.sync).not.toHaveBeenCalled();
    },
  );

  it("clears direct delivery and wake after a successful empty grant response", async () => {
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockResolvedValue(restoredSession);
    jest.spyOn(apiClient, "getMyModules").mockResolvedValue({ modules: [] });

    const view = renderHook(useAppShellReminderLifecycle);

    await waitFor(() => expect(view.result.current.modulesResolved).toBe(true));
    await waitFor(() => expect(mockDirectRuntime.disable).toHaveBeenCalled());
    expect(view.result.current.modules).toEqual([]);
    expect(mockNativeWakeBinding).toBeNull();
    expect(mockWakeDisable).not.toHaveBeenCalled();
    expect(apiClient.directAlertSnapshot).not.toHaveBeenCalled();
    expect(mockDirectRuntime.requestPermission).not.toHaveBeenCalled();
    expect(mockDirectRuntime.enable).not.toHaveBeenCalled();
  });

  it("relies on atomic native purge without a late JS wake call or wait", async () => {
    let finishDirectDisable!: () => void;
    const pendingDirectDisable = new Promise<void>((resolve) => {
      finishDirectDisable = resolve;
    });
    mockDirectDisable.mockImplementationOnce(() => {
      atomicallyPurgeNativeOwnership();
      return pendingDirectDisable;
    });
    mockWakeDisable.mockImplementation(() => {
      mockNativeWakeBinding = null;
      return new Promise<void>(() => undefined);
    });
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockResolvedValue(restoredSession);
    jest.spyOn(apiClient, "getMyModules").mockResolvedValue({ modules: [] });

    const view = renderHook(useAppShellReminderLifecycle);

    await waitFor(() => expect(mockDirectDisable).toHaveBeenCalledTimes(1));
    expect(mockNativeWakeBinding).toBeNull();

    mockNativeWakeBinding = replacementBinding;
    await act(async () => {
      finishDirectDisable();
      await pendingDirectDisable;
    });

    await waitFor(() =>
      expect(view.result.current.nativePush.state.status).toBe("off"),
    );
    expect(mockWakeDisable).not.toHaveBeenCalled();
    expect(mockNativeWakeBinding).toBe(replacementBinding);
  });

  it.each(["parent", "child"] as const)(
    "purges the prior native session promptly after successful %s login while grants fail",
    async (kind) => {
      let rejectModules!: (error: unknown) => void;
      const pendingModules = new Promise<{ modules: FamilyModule[] }>(
        (_resolve, reject) => {
          rejectModules = reject;
        },
      );
      jest
        .spyOn(apiClient, "getCurrentSession")
        .mockRejectedValue(new Error("request timed out"));
      jest.spyOn(apiClient, "getMyModules").mockReturnValue(pendingModules);
      jest.spyOn(apiClient, "login").mockImplementation(async () => {
        mockSnapshotActor = sameParentReplacementSession;
        mockSnapshotBinding = replacementBinding;
        return sameParentReplacementSession;
      });
      jest.spyOn(apiClient, "childLogin").mockImplementation(async () => {
        mockSnapshotActor = childReplacementSession;
        mockSnapshotBinding = replacementBinding;
        return childReplacementSession;
      });

      const view = renderHook(useAppShellReminderLifecycle);
      await waitFor(() =>
        expect(view.result.current.auth.sessionResolution).toBe(
          "indeterminate",
        ),
      );

      let login!: Promise<void>;
      act(() => {
        login =
          kind === "parent"
            ? view.result.current.auth.handleParentLogin({
                email: restoredSession.user.email,
                password: "fixture",
              })
            : view.result.current.auth.handleChildLogin({
                parentEmail: restoredSession.user.email,
                childName: "Child",
                password: "fixture",
              });
      });

      await waitFor(() => expect(mockDirectDisable).toHaveBeenCalled());
      expect(mockNativeWakeBinding).toBeNull();
      expect(mockWakeDisable).not.toHaveBeenCalled();
      expect(view.result.current.auth.session).toEqual(
        kind === "parent"
          ? sameParentReplacementSession
          : childReplacementSession,
      );
      expect(view.result.current.modules).toEqual([]);
      expect(mockDirectRuntime.status).not.toHaveBeenCalled();
      expect(mockDirectRuntime.sync).not.toHaveBeenCalled();

      await act(async () => {
        rejectModules(new ApiClientError(503, "Unavailable", undefined));
        await login;
      });
      expect(view.result.current.modulesResolved).toBe(false);
    },
  );

  it("purges a fresh same-person login before a failed snapshot can inherit consent", async () => {
    mockDirectDisable.mockImplementationOnce(() => {
      atomicallyPurgeNativeOwnership();
      return new Promise<void>(() => undefined);
    });
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockRejectedValue(new Error("request timed out"));
    jest
      .spyOn(apiClient, "getMyModules")
      .mockResolvedValue({ modules: [chores] });
    jest.spyOn(apiClient, "login").mockImplementation(async () => {
      mockSnapshotActor = sameParentReplacementSession;
      mockSnapshotBinding = replacementBinding;
      return sameParentReplacementSession;
    });
    jest
      .mocked(apiClient.directAlertSnapshot)
      .mockRejectedValue(new Error("snapshot unavailable"));

    const view = renderHook(useAppShellReminderLifecycle);
    await waitFor(() =>
      expect(view.result.current.auth.sessionResolution).toBe("indeterminate"),
    );

    await act(async () => {
      await view.result.current.auth.handleParentLogin({
        email: restoredSession.user.email,
        password: "fixture",
      });
    });

    await waitFor(() => expect(mockDirectRuntime.status).toHaveBeenCalled());
    expect(view.result.current.auth.session).toEqual(
      sameParentReplacementSession,
    );
    expect(mockDirectDisable).toHaveBeenCalledTimes(1);
    expect(mockNativeWakeBinding).toBeNull();
    expect(apiClient.directAlertSnapshot).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
  });

  it("keeps successful login safe when the optional Android bridge is missing", async () => {
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockRejectedValue(new Error("request timed out"));
    jest
      .spyOn(apiClient, "getMyModules")
      .mockResolvedValue({ modules: [chores] });
    jest.spyOn(apiClient, "login").mockImplementation(async () => {
      mockSnapshotActor = sameParentReplacementSession;
      mockSnapshotBinding = replacementBinding;
      return sameParentReplacementSession;
    });
    mockLoadDirectRuntime.mockResolvedValue(null);

    const view = renderHook(useAppShellReminderLifecycle);
    await waitFor(() =>
      expect(view.result.current.auth.sessionResolution).toBe("indeterminate"),
    );

    await act(async () => {
      await expect(
        view.result.current.auth.handleParentLogin({
          email: restoredSession.user.email,
          password: "fixture",
        }),
      ).resolves.toBeUndefined();
    });

    expect(view.result.current.auth.session).toEqual(
      sameParentReplacementSession,
    );
    expect(view.result.current.modules).toEqual([chores]);
    expect(mockDirectDisable).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
  });

  it.each(["logout", "account replacement", "credential revocation"] as const)(
    "clears direct delivery and wake on explicit %s",
    async (transition) => {
      jest
        .spyOn(apiClient, "getCurrentSession")
        .mockResolvedValue(restoredSession);
      jest
        .spyOn(apiClient, "getMyModules")
        .mockResolvedValue({ modules: [chores] });
      jest.spyOn(apiClient, "logout").mockImplementation(async () => {
        apiClient.clearAuthentication();
      });
      jest.spyOn(apiClient, "login").mockImplementation(async () => {
        apiClient.clearAuthentication();
        mockSnapshotActor = replacementSession;
        mockSnapshotBinding = replacementBinding;
        return replacementSession;
      });

      const view = renderHook(useAppShellReminderLifecycle);
      await waitFor(() =>
        expect(mockDirectRuntime.sync).toHaveBeenCalledTimes(1),
      );
      mockDirectRuntime.disable.mockClear();
      mockWakeDisable.mockClear();

      if (transition === "logout") {
        await act(async () => {
          await view.result.current.auth.handleLogout();
        });
      } else if (transition === "account replacement") {
        await act(async () => {
          await view.result.current.auth.handleParentLogin({
            email: "replacement@example.test",
            password: "fixture",
          });
        });
      } else {
        act(() => {
          view.result.current.auth.clearSession("Credentials changed.");
        });
      }

      await waitFor(() => expect(mockDirectRuntime.disable).toHaveBeenCalled());
      expect(mockNativeWakeBinding).toBeNull();
      if (transition === "account replacement") {
        expect(mockWakeDisable).not.toHaveBeenCalled();
      } else {
        expect(mockWakeDisable).toHaveBeenCalled();
      }
      expect(mockDirectRuntime.requestPermission).not.toHaveBeenCalled();
      expect(mockDirectRuntime.enable).not.toHaveBeenCalled();
    },
  );

  it.each([401, 403])(
    "clears grants and atomically disables an armed owner on latest module status %s",
    async (status) => {
      jest
        .spyOn(apiClient, "getCurrentSession")
        .mockResolvedValue(restoredSession);
      jest
        .spyOn(apiClient, "getMyModules")
        .mockResolvedValueOnce({ modules: [chores] })
        .mockRejectedValueOnce(new ApiClientError(status, "Denied", undefined));

      const view = renderHook(useAppShellReminderLifecycle);
      await waitFor(() =>
        expect(mockDirectRuntime.sync).toHaveBeenCalledTimes(1),
      );
      mockDirectDisable.mockClear();
      mockWakeDisable.mockClear();

      await act(async () => {
        await expect(view.result.current.loadModules()).rejects.toMatchObject({
          status,
        });
      });

      await waitFor(() => expect(mockDirectDisable).toHaveBeenCalled());
      expect(view.result.current.auth.session).toEqual(restoredSession);
      expect(view.result.current.modules).toEqual([]);
      expect(view.result.current.modulesResolved).toBe(false);
      expect(mockNativeWakeBinding).toBeNull();
      expect(mockWakeDisable).not.toHaveBeenCalled();
    },
  );

  it.each([401, 403])(
    "atomically disables a waiting lease when a module retry confirms status %s",
    async (status) => {
      jest
        .spyOn(apiClient, "getCurrentSession")
        .mockResolvedValue(restoredSession);
      jest
        .spyOn(apiClient, "getMyModules")
        .mockRejectedValueOnce(
          new ApiClientError(503, "Unavailable", undefined),
        )
        .mockRejectedValueOnce(new ApiClientError(status, "Denied", undefined));

      const view = renderHook(useAppShellReminderLifecycle);
      await waitFor(() =>
        expect(view.result.current.auth.bootstrapping).toBe(false),
      );
      expect(view.result.current.auth.session).toEqual(restoredSession);
      expect(mockDirectDisable).not.toHaveBeenCalled();

      await act(async () => {
        await expect(view.result.current.loadModules()).rejects.toMatchObject({
          status,
        });
      });

      await waitFor(() => expect(mockDirectDisable).toHaveBeenCalled());
      expect(view.result.current.modules).toEqual([]);
      expect(view.result.current.modulesResolved).toBe(false);
      expect(mockNativeWakeBinding).toBeNull();
      expect(mockWakeDisable).not.toHaveBeenCalled();
    },
  );

  it("keeps a temporary latest module failure fail-closed without purge or lease extension", async () => {
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockResolvedValue(restoredSession);
    jest
      .spyOn(apiClient, "getMyModules")
      .mockResolvedValueOnce({ modules: [chores] })
      .mockRejectedValueOnce(new ApiClientError(503, "Unavailable", undefined));

    const view = renderHook(useAppShellReminderLifecycle);
    await waitFor(() =>
      expect(mockDirectRuntime.sync).toHaveBeenCalledTimes(1),
    );
    mockDirectDisable.mockClear();
    mockWakeDisable.mockClear();

    await act(async () => {
      await expect(view.result.current.loadModules()).rejects.toMatchObject({
        status: 503,
      });
    });

    expect(view.result.current.modulesResolved).toBe(false);
    expect(mockDirectDisable).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
    expect(mockDirectRuntime.sync).toHaveBeenCalledTimes(1);
    expect(mockNativeWakeBinding).toBe(mockBinding);
  });

  it("ignores a stale module authorization rejection after a newer grant succeeds", async () => {
    let rejectOldModules!: (error: unknown) => void;
    const oldModules = new Promise<{ modules: FamilyModule[] }>(
      (_resolve, reject) => {
        rejectOldModules = reject;
      },
    );
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockResolvedValue(restoredSession);
    jest
      .spyOn(apiClient, "getMyModules")
      .mockReturnValueOnce(oldModules)
      .mockResolvedValueOnce({ modules: [chores] });

    const view = renderHook(useAppShellReminderLifecycle);
    await waitFor(() =>
      expect(view.result.current.auth.session).toEqual(restoredSession),
    );
    await act(async () => {
      await view.result.current.loadModules();
    });

    await act(async () => {
      rejectOldModules(new ApiClientError(401, "Stale denial", undefined));
      await oldModules.catch(() => undefined);
    });

    await waitFor(() =>
      expect(view.result.current.auth.bootstrapping).toBe(false),
    );
    await waitFor(() =>
      expect(mockDirectRuntime.sync).toHaveBeenCalledTimes(1),
    );
    expect(view.result.current.auth.session).toEqual(restoredSession);
    expect(view.result.current.modules).toEqual([chores]);
    expect(view.result.current.modulesResolved).toBe(true);
    expect(mockDirectDisable).not.toHaveBeenCalled();
    expect(mockWakeDisable).not.toHaveBeenCalled();
  });

  it("does not let delayed cleanup from an older login clobber a newer session", async () => {
    let resolveOldRuntime!: (runtime: DirectAlertRuntime | null) => void;
    const oldRuntime = new Promise<DirectAlertRuntime | null>((resolve) => {
      resolveOldRuntime = resolve;
    });
    mockLoadDirectRuntime
      .mockReturnValueOnce(oldRuntime)
      .mockResolvedValue(mockDirectRuntime);
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockRejectedValue(new Error("request timed out"));
    let loginCount = 0;
    jest.spyOn(apiClient, "login").mockImplementation(async () => {
      loginCount += 1;
      const session =
        loginCount === 1 ? sameParentReplacementSession : replacementSession;
      mockSnapshotActor = session;
      mockSnapshotBinding =
        loginCount === 1 ? replacementBinding : newerReplacementBinding;
      return session;
    });
    jest
      .spyOn(apiClient, "getMyModules")
      .mockRejectedValue(new ApiClientError(503, "Unavailable", undefined));

    const view = renderHook(useAppShellReminderLifecycle);
    await waitFor(() =>
      expect(view.result.current.auth.sessionResolution).toBe("indeterminate"),
    );

    let olderLogin!: Promise<void>;
    act(() => {
      olderLogin = view.result.current.auth.handleParentLogin({
        email: restoredSession.user.email,
        password: "fixture",
      });
    });
    await waitFor(() => expect(mockLoadDirectRuntime).toHaveBeenCalledTimes(1));

    await act(async () => {
      await view.result.current.auth.handleParentLogin({
        email: replacementSession.user.email,
        password: "fixture",
      });
    });
    expect(mockDirectDisable).toHaveBeenCalledTimes(1);
    expect(view.result.current.auth.session).toEqual(replacementSession);

    mockCurrentStatus = {
      ...mockArmedStatus,
      binding: newerReplacementBinding,
      lastSyncMs: Date.now(),
      validUntilMs: Date.now() + 86_400_000,
    };
    mockNativeWakeBinding = newerReplacementBinding;
    await act(async () => {
      resolveOldRuntime(mockDirectRuntime);
      await olderLogin;
    });

    expect(mockDirectDisable).toHaveBeenCalledTimes(1);
    expect(mockNativeWakeBinding).toBe(newerReplacementBinding);
    expect(view.result.current.auth.session).toEqual(replacementSession);
  });

  it("does not restore grants from a completion that arrives after credential revocation", async () => {
    let resolveModules!: (value: { modules: FamilyModule[] }) => void;
    const pendingModules = new Promise<{ modules: FamilyModule[] }>(
      (resolve) => {
        resolveModules = resolve;
      },
    );
    jest
      .spyOn(apiClient, "getCurrentSession")
      .mockResolvedValue(restoredSession);
    jest.spyOn(apiClient, "getMyModules").mockReturnValue(pendingModules);

    const view = renderHook(useAppShellReminderLifecycle);
    await waitFor(() =>
      expect(view.result.current.auth.session).toEqual(restoredSession),
    );

    act(() => {
      view.result.current.auth.clearSession("Credentials changed.");
    });
    await act(async () => {
      resolveModules({ modules: [chores] });
      await pendingModules;
    });

    expect(view.result.current.auth.session).toBeNull();
    expect(view.result.current.modules).toEqual([]);
    expect(view.result.current.modulesResolved).toBe(false);
    expect(mockDirectRuntime.status).not.toHaveBeenCalled();
    expect(mockDirectRuntime.sync).not.toHaveBeenCalled();
    expect(mockDirectRuntime.requestPermission).not.toHaveBeenCalled();
    expect(mockDirectRuntime.enable).not.toHaveBeenCalled();
  });
});

function useAppShellReminderLifecycle() {
  const moduleState = useModules();
  const auth = useSessionBootstrap(moduleState);
  const nativePushPending = nativePushOwnerPending({
    bootstrapping: auth.bootstrapping,
    sessionIndeterminate: auth.sessionResolution === "indeterminate",
    signedIn: auth.session !== null,
    modulesResolved: moduleState.modulesResolved ?? false,
  });
  const nativePush = useNativePush(
    auth.session,
    moduleState.modules,
    jest.fn(),
    nativePushPending,
  );
  return { ...moduleState, auth, nativePush };
}

function directSnapshot(
  session: AuthSessionResponse,
  binding: string,
): DirectAlertSnapshot {
  return {
    version: 1,
    user_id: session.user.id,
    household_id: session.user.household_id,
    binding,
    now_ms: Date.now(),
    valid_until_ms: Date.now() + 86_400_000,
    enabled: ["chores"],
    alerts: [],
  };
}

function copyStatus(status: DirectStatus): DirectStatus {
  return { ...status, modules: [...status.modules] };
}

function atomicallyPurgeNativeOwnership() {
  mockCurrentStatus = mockOffStatus;
  mockNativeWakeBinding = null;
}
