import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../api/client";
import type { AuthSessionResponse, FamilyModule } from "../api/models";
import { defaultTabForRole } from "../navigation/tabs";
import type { AppTab } from "../navigation/types";
import { formatError, isUnauthorized } from "../utils/format";
import { loadUnifiedWakeRuntime } from "../features/notifications/lib/unifiedWakeRuntime";
import { retireAndroidReminderSession } from "./reminderSessionLifecycle";

export type ParentLoginInput = { email: string; password: string };
export type ChildLoginInput = {
  parentEmail: string;
  childName: string;
  password: string;
};
export type SessionResolution =
  | "checking"
  | "authenticated"
  | "anonymous"
  | "indeterminate";

export function useSessionBootstrap({
  loadModules,
  resetModules,
  setModules,
}: {
  loadModules: () => Promise<FamilyModule[]>;
  resetModules?: () => void;
  setModules: (modules: FamilyModule[]) => void;
}) {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>("home");
  const [bootstrapping, setBootstrapping] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [sessionResolution, setSessionResolution] =
    useState<SessionResolution>("checking");
  const generation = useRef(0);
  const invalidateModules = useCallback(() => {
    if (resetModules) resetModules();
    else setModules([]);
  }, [resetModules, setModules]);

  const clearSession = useCallback(
    (message: string | null = null, disableWake = true) => {
      // Authentication may already be invalid; local cleanup is still immediate and offline-safe.
      if (disableWake) {
        try {
          void loadUnifiedWakeRuntime()
            ?.disable()
            .catch(() => undefined);
        } catch {
          // Optional native cleanup must not block authentication teardown.
        }
      }
      generation.current += 1;
      apiClient.clearAuthentication();
      setSession(null);
      setSessionResolution("anonymous");
      invalidateModules();
      setActiveTab("home");
      setBootstrapError(message);
      setBootstrapping(false);
    },
    [invalidateModules],
  );

  useEffect(() => {
    let cancelled = false;
    const request = generation.current;
    const current = () => !cancelled && request === generation.current;
    async function bootstrapSession() {
      try {
        const currentSession = await apiClient.getCurrentSession();
        if (!current()) return;
        setSession(currentSession);
        setSessionResolution("authenticated");
        setActiveTab(defaultTabForRole(currentSession.user.role));
        try {
          await loadModules();
        } catch (error) {
          if (current()) {
            const message = `Signed in, but modules could not load: ${formatError(error)}`;
            if (isConfirmedSessionLoss(error)) clearSession(message);
            else setBootstrapError(message);
          }
        }
      } catch (error) {
        if (current()) {
          if (isConfirmedSessionLoss(error)) {
            clearSession(isUnauthorized(error) ? null : formatError(error));
          } else {
            setSessionResolution("indeterminate");
            setBootstrapError(formatError(error));
          }
        }
      } finally {
        if (current()) setBootstrapping(false);
      }
    }
    void bootstrapSession();
    return () => {
      cancelled = true;
    };
  }, [clearSession, loadModules]);

  const applyAuthenticatedSession = useCallback(
    async (nextSession: AuthSessionResponse, request: number) => {
      if (request !== generation.current) return;
      invalidateModules();
      setSession(nextSession);
      setSessionResolution("authenticated");
      setActiveTab(defaultTabForRole(nextSession.user.role));
      setBootstrapError(null);
      setBootstrapping(false);
      try {
        await loadModules();
      } catch (error) {
        if (request === generation.current) {
          const message = `Signed in, but modules could not load: ${formatError(error)}`;
          if (isConfirmedSessionLoss(error)) clearSession(message);
          else setBootstrapError(message);
        }
      }
    },
    [clearSession, invalidateModules, loadModules],
  );

  const handleParentLogin = useCallback(
    async ({ email, password }: ParentLoginInput) => {
      const request = ++generation.current;
      const nextSession = await apiClient.login({
        email: email.trim(),
        password,
      });
      const authenticationGeneration = apiClient.authenticationGeneration;
      await retireAndroidReminderSession(
        () =>
          request === generation.current &&
          authenticationGeneration === apiClient.authenticationGeneration,
      );
      if (
        request !== generation.current ||
        authenticationGeneration !== apiClient.authenticationGeneration
      )
        return;
      await applyAuthenticatedSession(nextSession, request);
    },
    [applyAuthenticatedSession],
  );

  const handleChildLogin = useCallback(
    async ({ parentEmail, childName, password }: ChildLoginInput) => {
      const request = ++generation.current;
      const nextSession = await apiClient.childLogin({
        parent_email: parentEmail.trim(),
        child_name: childName.trim(),
        password,
      });
      const authenticationGeneration = apiClient.authenticationGeneration;
      await retireAndroidReminderSession(
        () =>
          request === generation.current &&
          authenticationGeneration === apiClient.authenticationGeneration,
      );
      if (
        request !== generation.current ||
        authenticationGeneration !== apiClient.authenticationGeneration
      )
        return;
      await applyAuthenticatedSession(nextSession, request);
    },
    [applyAuthenticatedSession],
  );

  const handleLogout = useCallback(async () => {
    const request = ++generation.current;
    try {
      void loadUnifiedWakeRuntime()
        ?.disable()
        .catch(() => undefined);
    } catch {
      // Optional native cleanup must not block server logout.
    }
    const logout = apiClient.logout();
    try {
      await logout;
    } finally {
      if (request === generation.current) clearSession(null, false);
    }
  }, [clearSession]);

  return {
    activeTab,
    bootstrapping,
    bootstrapError,
    clearSession,
    handleChildLogin,
    handleLogout,
    handleParentLogin,
    session,
    sessionResolution,
    setActiveTab,
    setBootstrapError,
  };
}

function isConfirmedSessionLoss(error: unknown): boolean {
  return error instanceof ApiClientError && [401, 403].includes(error.status);
}
