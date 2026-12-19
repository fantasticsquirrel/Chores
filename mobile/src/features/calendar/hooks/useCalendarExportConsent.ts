import type {
  CalendarExportConsentItem,
  CalendarExportConsentResponse,
} from "@family-manager/family-api/models/calendar";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError, apiClient } from "../../../api/client";
import { formatError } from "../../../utils/format";
import { operationId } from "../lib/calendarPresentation";

export function useCalendarExportConsent(accountKey: string) {
  const [state, setState] = useState<CalendarExportConsentResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [changingMemberId, setChangingMemberId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const operation = useRef<{ fingerprint: string; id: string } | null>(null);

  const refresh = useCallback(async () => {
    const owner = generation.current;
    setLoading(true);
    try {
      const current = await apiClient.calendarExportConsent();
      if (owner !== generation.current) return null;
      setState(current);
      setError(null);
      return current;
    } catch (caught) {
      if (owner !== generation.current) return null;
      setState(null);
      setError(`Could not check export permission: ${formatError(caught)}`);
      return null;
    } finally {
      if (owner === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    generation.current += 1;
    setState(null);
    setError(null);
    operation.current = null;
    void refresh();
    return () => {
      generation.current += 1;
    };
  }, [accountKey, refresh]);

  async function update(item: CalendarExportConsentItem, allowed: boolean) {
    const fingerprint = `${item.member_id}:${item.version}:${allowed}`;
    if (operation.current?.fingerprint !== fingerprint) {
      operation.current = {
        fingerprint,
        id: operationId("export-consent"),
      };
    }
    setChangingMemberId(item.member_id);
    setError(null);
    try {
      const changed = await apiClient.calendarExportConsentUpdate(
        item.member_id,
        {
          operation_id: operation.current.id,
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
        await refresh();
      }
      setError(`Could not change export permission: ${formatError(caught)}`);
    } finally {
      setChangingMemberId(null);
    }
  }

  return { changingMemberId, error, loading, refresh, state, update };
}
