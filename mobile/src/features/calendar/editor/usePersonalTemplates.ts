import type {
  CalendarTemplate,
  CalendarTemplateWrite,
} from "@family-manager/family-api/models";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api/client";
import { formatError } from "../../../utils/format";
import { newOperationId } from "./editorState";

type Operation = { key: string; id: string } | null;

export function usePersonalTemplates(enabled: boolean) {
  const [templates, setTemplates] = useState<CalendarTemplate[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const request = useRef(0);
  const createOperation = useRef<Operation>(null);
  const deleteOperation = useRef<Operation>(null);

  const clear = useCallback(() => {
    request.current += 1;
    setTemplates([]);
    setError(null);
    createOperation.current = null;
    deleteOperation.current = null;
  }, []);

  const withAccess = useCallback(
    async <T>(current: () => boolean, task: () => Promise<T>): Promise<T> => {
      const generation = apiClient.authenticationGeneration;
      return apiClient.withAuthentication(
        generation,
        async () => {
          const verifyGrant = async () => {
            const calendar = (await apiClient.getMyModules()).modules.find(
              (item) => item.key === "calendar",
            );
            if (!enabled || !calendar || calendar.can_manage === false) {
              throw new Error("Calendar template access is unavailable.");
            }
          };
          await verifyGrant();
          const result = await task();
          await verifyGrant();
          return result;
        },
        () => alive.current && current(),
      );
    },
    [enabled],
  );

  const load = useCallback(async () => {
    if (!enabled) {
      clear();
      setLoading(false);
      return;
    }
    const call = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const result = await withAccess(
        () => call === request.current,
        async () => (await apiClient.calendarTemplates()).items,
      );
      if (!alive.current || call !== request.current) return;
      setTemplates(result);
    } catch (caught) {
      if (!alive.current || call !== request.current) return;
      setTemplates([]);
      setError(formatError(caught));
    } finally {
      if (alive.current && call === request.current) setLoading(false);
    }
  }, [clear, enabled, withAccess]);

  useEffect(() => {
    alive.current = true;
    const unsubscribe = apiClient.subscribeAuthentication(clear);
    void load();
    return () => {
      alive.current = false;
      clear();
      unsubscribe();
    };
  }, [clear, load]);

  async function create(template: CalendarTemplateWrite): Promise<boolean> {
    const key = JSON.stringify(template);
    const id =
      createOperation.current?.key === key
        ? createOperation.current.id
        : newOperationId();
    createOperation.current = { key, id };
    setBusy(true);
    setError(null);
    try {
      const saved = await withAccess(
        () => true,
        async () =>
          (
            await apiClient.calendarTemplateCreate({
              operation_id: id,
              template,
            })
          ).result,
      );
      if (!alive.current) return false;
      setTemplates((items) => [...items, saved].sort(byName));
      createOperation.current = null;
      return true;
    } catch (caught) {
      if (alive.current) {
        if (isAccessLoss(caught)) clear();
        setError(formatError(caught));
      }
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function remove(template: CalendarTemplate): Promise<boolean> {
    const key = `${template.id}:${template.version}`;
    const id =
      deleteOperation.current?.key === key
        ? deleteOperation.current.id
        : newOperationId();
    deleteOperation.current = { key, id };
    setBusy(true);
    setError(null);
    try {
      await withAccess(
        () => true,
        () =>
          apiClient.calendarTemplateDelete(template.id, {
            operation_id: id,
            expected_version: template.version,
          }),
      );
      if (!alive.current) return false;
      setTemplates((items) => items.filter((item) => item.id !== template.id));
      deleteOperation.current = null;
      return true;
    } catch (caught) {
      if (alive.current) {
        if (isAccessLoss(caught)) clear();
        setError(formatError(caught));
      }
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return { busy, create, error, loading, remove, templates };
}

function byName(left: CalendarTemplate, right: CalendarTemplate): number {
  return left.name.localeCompare(right.name);
}

function isAccessLoss(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.status === 401 || error.status === 403)
  );
}
