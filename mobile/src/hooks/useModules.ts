import { useCallback, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../api/client";
import type { FamilyModule } from "../api/models";
import { retireAndroidReminderSession } from "./reminderSessionLifecycle";

export type ModulesState = {
  loadModules: () => Promise<FamilyModule[]>;
  modules: FamilyModule[];
  modulesResolved?: boolean;
  resetModules?: () => void;
  setModules: (modules: FamilyModule[]) => void;
};

export function useModules(): ModulesState {
  const [modules, setModulesState] = useState<FamilyModule[]>([]);
  const [modulesResolved, setModulesResolved] = useState(false);
  const generation = useRef(0);

  const setModules = useCallback((next: FamilyModule[]) => {
    generation.current += 1;
    setModulesState(next);
    setModulesResolved(true);
  }, []);

  const resetModules = useCallback(() => {
    generation.current += 1;
    setModulesState([]);
    setModulesResolved(false);
  }, []);

  const loadModules = useCallback(async (): Promise<FamilyModule[]> => {
    const request = ++generation.current;
    setModulesResolved(false);
    try {
      const response = await apiClient.getMyModules();
      if (request !== generation.current) return [];
      setModulesState(response.modules);
      setModulesResolved(true);
      return response.modules;
    } catch (error: unknown) {
      if (request !== generation.current) {
        if (isConfirmedSessionLoss(error)) return [];
        throw error;
      }
      if (isConfirmedSessionLoss(error)) {
        setModulesState([]);
        apiClient.clearAuthentication();
        const authenticationGeneration = apiClient.authenticationGeneration;
        await retireAndroidReminderSession(
          () =>
            request === generation.current &&
            authenticationGeneration === apiClient.authenticationGeneration,
        );
      } else {
        setModulesState((current) =>
          current.filter((module) => module.key !== "calendar"),
        );
      }
      throw error;
    }
  }, []);

  return { loadModules, modules, modulesResolved, resetModules, setModules };
}

function isConfirmedSessionLoss(error: unknown): boolean {
  return error instanceof ApiClientError && [401, 403].includes(error.status);
}
