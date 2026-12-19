import type {
  CalendarTemplate,
  CalendarTemplateWrite,
} from "@family-manager/family-api";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api";

type Operation = { key: string; id: string } | null;

function operationId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `calendar-template-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Saved templates are unavailable.";
}

export function usePersonalTemplates(enabled: boolean) {
  const [templates, setTemplates] = useState<CalendarTemplate[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const request = useRef(0);
  const createOperation = useRef<Operation>(null);
  const deleteOperation = useRef<Operation>(null);

  const accessKey = useCallback(async (): Promise<string> => {
    const [session, modules] = await Promise.all([
      apiClient.getCurrentSession(),
      apiClient.getMyModules(),
    ]);
    const calendar = modules.modules.find((item) => item.key === "calendar");
    if (!enabled || !calendar || calendar.can_manage === false) {
      throw new Error("Calendar template access is unavailable.");
    }
    return `${session.user.household_id}:${session.user.id}`;
  }, [enabled]);

  const clear = useCallback(() => {
    request.current += 1;
    setTemplates([]);
    createOperation.current = null;
    deleteOperation.current = null;
  }, []);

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
      const before = await accessKey();
      const response = await apiClient.calendarTemplates();
      const after = await accessKey();
      if (!alive.current || call !== request.current || before !== after)
        return;
      setTemplates(response.items);
    } catch (caught) {
      if (!alive.current || call !== request.current) return;
      setTemplates([]);
      setError(errorText(caught));
    } finally {
      if (alive.current && call === request.current) setLoading(false);
    }
  }, [accessKey, clear, enabled]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      clear();
    };
  }, [clear, load]);

  async function create(template: CalendarTemplateWrite): Promise<boolean> {
    const key = JSON.stringify(template);
    const operation =
      createOperation.current?.key === key
        ? createOperation.current.id
        : operationId();
    createOperation.current = { key, id: operation };
    setBusy(true);
    setError(null);
    try {
      const before = await accessKey();
      const response = await apiClient.calendarTemplateCreate({
        operation_id: operation,
        template,
      });
      const after = await accessKey();
      if (!alive.current || before !== after) {
        clear();
        return false;
      }
      setTemplates((items) => [...items, response.result].sort(byName));
      createOperation.current = null;
      return true;
    } catch (caught) {
      if (alive.current) {
        if (isAccessLoss(caught)) clear();
        setError(errorText(caught));
      }
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function remove(template: CalendarTemplate): Promise<boolean> {
    const key = `${template.id}:${template.version}`;
    const operation =
      deleteOperation.current?.key === key
        ? deleteOperation.current.id
        : operationId();
    deleteOperation.current = { key, id: operation };
    setBusy(true);
    setError(null);
    try {
      const before = await accessKey();
      await apiClient.calendarTemplateDelete(template.id, {
        operation_id: operation,
        expected_version: template.version,
      });
      const after = await accessKey();
      if (!alive.current || before !== after) {
        clear();
        return false;
      }
      setTemplates((items) => items.filter((item) => item.id !== template.id));
      deleteOperation.current = null;
      return true;
    } catch (caught) {
      if (alive.current) {
        if (isAccessLoss(caught)) clear();
        setError(errorText(caught));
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
