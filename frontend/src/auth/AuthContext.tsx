import type { ReactElement, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { apiClient, type AuthSessionResponse, type AuthUser } from "../api";
import { isUnauthorizedError } from "../lib/errors";
import { familyModules } from "../modules/registry";
import { AuthContext, type AuthContextValue, type AuthStatus } from "./context";

type AuthProviderProps = {
  children: ReactNode;
};

type ModuleAccess = {
  moduleKeys: string[];
  manageableModuleKeys: string[];
};

type ModulesResponse = Awaited<ReturnType<typeof apiClient.getMyModules>>;

export function AuthProvider({ children }: AuthProviderProps): ReactElement {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [moduleKeys, setModuleKeys] = useState<string[]>([]);
  const [manageableModuleKeys, setManageableModuleKeys] = useState<string[]>(
    [],
  );
  const [sessionVersion, setSessionVersion] = useState(0);

  // Session generation owns identity and access. Discovery generation orders
  // concurrent checks within that one session.
  const generations = useRef({ session: 0, discovery: 0 });
  const candidateUser = useRef<AuthUser | null>(null);
  const verifiedUser = useRef<AuthUser | null>(null);

  const clearPublishedAccess = useCallback((nextStatus: AuthStatus): void => {
    verifiedUser.current = null;
    setUser(null);
    setModuleKeys([]);
    setManageableModuleKeys([]);
    setStatus(nextStatus);
  }, []);

  const publishAnonymous = useCallback((): void => {
    candidateUser.current = null;
    clearPublishedAccess("anonymous");
  }, [clearPublishedAccess]);

  const discoverForSession = useCallback(
    async (
      sessionOwner: number,
      sessionUser: AuthUser,
      clearWhilePending: boolean,
    ): Promise<void> => {
      const discoveryOwner = ++generations.current.discovery;
      const ownsDiscovery = () =>
        sessionOwner === generations.current.session &&
        discoveryOwner === generations.current.discovery;

      if (clearWhilePending) {
        clearPublishedAccess("loading");
      }

      try {
        const response = await apiClient.getMyModules();
        if (!ownsDiscovery()) {
          return;
        }

        const access = getDiscoveredModuleAccess(sessionUser, response);
        candidateUser.current = sessionUser;
        verifiedUser.current = sessionUser;
        setUser(sessionUser);
        setModuleKeys(access.moduleKeys);
        setManageableModuleKeys(access.manageableModuleKeys);
        setStatus("authenticated");
      } catch (error: unknown) {
        if (!ownsDiscovery()) {
          return;
        }

        if (isUnauthorizedError(error)) {
          publishAnonymous();
        } else {
          // Retain the unexposed candidate only so a retry can repeat discovery
          // for the same server-authenticated session.
          candidateUser.current = sessionUser;
          clearPublishedAccess("error");
        }
        throw error;
      }
    },
    [clearPublishedAccess, publishAnonymous],
  );

  const bootstrapSession = useCallback(async (): Promise<void> => {
    const owner = ++generations.current.session;
    ++generations.current.discovery;
    candidateUser.current = null;
    setSessionVersion(owner);
    clearPublishedAccess("loading");

    let session: AuthSessionResponse;
    try {
      session = await apiClient.getCurrentSession();
    } catch (error: unknown) {
      if (owner !== generations.current.session) {
        return;
      }
      if (isUnauthorizedError(error)) {
        publishAnonymous();
      } else {
        clearPublishedAccess("error");
      }
      return;
    }

    if (owner !== generations.current.session) {
      return;
    }
    candidateUser.current = session.user;
    try {
      await discoverForSession(owner, session.user, true);
    } catch {
      // Discovery publishes its retryable fail-closed state.
    }
  }, [clearPublishedAccess, discoverForSession, publishAnonymous]);

  useEffect(() => {
    void bootstrapSession();
    const ownership = generations.current;
    return () => {
      ++ownership.session;
      ++ownership.discovery;
    };
  }, [bootstrapSession]);

  const setAuthenticatedSession = useCallback(
    (session: AuthSessionResponse): void => {
      const owner = ++generations.current.session;
      ++generations.current.discovery;
      candidateUser.current = session.user;
      setSessionVersion(owner);
      clearPublishedAccess("loading");
      void discoverForSession(owner, session.user, true).catch(() => undefined);
    },
    [clearPublishedAccess, discoverForSession],
  );

  const clearSession = useCallback((): void => {
    const owner = ++generations.current.session;
    ++generations.current.discovery;
    candidateUser.current = null;
    setSessionVersion(owner);
    publishAnonymous();
  }, [publishAnonymous]);

  const logout = useCallback(async (): Promise<void> => {
    const owner = ++generations.current.session;
    ++generations.current.discovery;
    candidateUser.current = null;
    setSessionVersion(owner);
    clearPublishedAccess("loading");

    try {
      await apiClient.logout();
    } catch (error: unknown) {
      if (owner !== generations.current.session) {
        return;
      }
      clearPublishedAccess("error");
      throw error;
    }

    if (owner === generations.current.session) {
      publishAnonymous();
    }
  }, [clearPublishedAccess, publishAnonymous]);

  const refreshModuleAccess = useCallback(async (): Promise<void> => {
    const owner = sessionVersion;
    if (owner !== generations.current.session) {
      return;
    }

    if (user !== null && verifiedUser.current === user) {
      await discoverForSession(owner, user, false);
      return;
    }

    const candidate = candidateUser.current;
    if (candidate !== null) {
      await discoverForSession(owner, candidate, true);
      return;
    }

    await bootstrapSession();
  }, [bootstrapSession, discoverForSession, sessionVersion, user]);

  const contextValue = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      moduleKeys,
      manageableModuleKeys,
      refreshModuleAccess,
      setAuthenticatedSession,
      clearSession,
      logout,
    }),
    [
      clearSession,
      logout,
      manageableModuleKeys,
      moduleKeys,
      refreshModuleAccess,
      setAuthenticatedSession,
      status,
      user,
    ],
  );

  return (
    <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>
  );
}

function getDiscoveredModuleAccess(
  user: AuthUser,
  response: ModulesResponse,
): ModuleAccess {
  const modules = response.modules.filter((module) =>
    familyModules.some(
      (registered) =>
        registered.key === module.key &&
        (registered.roles.includes(user.role) ||
          (registered.key === "chores" && user.role === "CHILD")),
    ),
  );
  return {
    moduleKeys: modules.map((module) => module.key),
    manageableModuleKeys: modules
      .filter((module) => module.can_manage === true)
      .map((module) => module.key),
  };
}
