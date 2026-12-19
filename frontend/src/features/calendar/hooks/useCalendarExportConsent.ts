import type {
  CalendarExportConsentItem,
  CalendarExportConsentResponse,
} from "@family-manager/family-api";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { useAuth } from "../../../auth/useAuth";
import { formatApiError } from "../../../lib/errors";
import { calendarOperationId } from "../lib/calendarPageHelpers";

export const CALENDAR_EXPORT_CONSENT_REFRESH =
  "calendar-export-consent-refresh";

export function notifyCalendarExportConsentRefresh(): void {
  window.dispatchEvent(new Event(CALENDAR_EXPORT_CONSENT_REFRESH));
}

export function useCalendarExportConsent(enabled = true) {
  const { user } = useAuth();
  const [state, setState] = useState<CalendarExportConsentResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(enabled);
  const [changingMemberId, setChangingMemberId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const operation = useRef<{
    fingerprint: string;
    operationId: string;
  } | null>(null);
  const sessionKey = `${user?.household_id ?? "none"}:${user?.id ?? "none"}`;

  const load =
    useCallback(async (): Promise<CalendarExportConsentResponse | null> => {
      if (!enabled || !user) return null;
      const owner = generation.current;
      setLoading(true);
      setError(null);
      try {
        const current = await apiClient.calendarExportConsent();
        if (owner !== generation.current) return null;
        setState(current);
        return current;
      } catch (caught) {
        if (owner !== generation.current) return null;
        setState(null);
        setError(
          `Could not check export permission: ${formatApiError(caught)}`,
        );
        return null;
      } finally {
        if (owner === generation.current) setLoading(false);
      }
    }, [enabled, user]);

  useEffect(() => {
    generation.current += 1;
    setState(null);
    setError(null);
    operation.current = null;
    if (!enabled || !user) {
      setLoading(false);
      return;
    }
    void load();
    const refresh = () => void load();
    window.addEventListener(CALENDAR_EXPORT_CONSENT_REFRESH, refresh);
    return () => {
      generation.current += 1;
      window.removeEventListener(CALENDAR_EXPORT_CONSENT_REFRESH, refresh);
    };
  }, [enabled, load, sessionKey, user]);

  async function update(item: CalendarExportConsentItem, allowed: boolean) {
    const fingerprint = `${item.member_id}:${item.version}:${allowed}`;
    if (operation.current?.fingerprint !== fingerprint) {
      operation.current = {
        fingerprint,
        operationId: calendarOperationId("export-consent"),
      };
    }
    setChangingMemberId(item.member_id);
    setError(null);
    try {
      const changed = await apiClient.calendarExportConsentUpdate(
        item.member_id,
        {
          operation_id: operation.current.operationId,
          expected_version: item.version,
          enabled: allowed,
        },
      );
      operation.current = null;
      setState((current) =>
        current
          ? {
              ...current,
              items: current.items.map((candidate) =>
                candidate.member_id === item.member_id
                  ? changed.result
                  : candidate,
              ),
            }
          : current,
      );
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 409) {
        operation.current = null;
        await load();
      }
      setError(`Could not change export permission: ${formatApiError(caught)}`);
    } finally {
      setChangingMemberId(null);
    }
  }

  const isChild = user?.role === "CHILD";
  const allowed = !isChild || state?.items[0]?.allowed === true;
  return {
    allowed,
    changingMemberId,
    error,
    isChild,
    loading,
    refresh: load,
    state,
    update,
  };
}
