import type {
  CalendarDisplay,
  CalendarDisplayPairingDetails,
  CalendarDisplayPolicy,
} from "@family-manager/family-api";
import { useRef, type Dispatch, type SetStateAction } from "react";

import { apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { calendarOperationId } from "../lib/calendarPageHelpers";

type Context = {
  pairingCode: string;
  pairingDetails: CalendarDisplayPairingDetails | null;
  pairingPolicy: CalendarDisplayPolicy | null;
  pairingDeviceName: string;
  pairingPreviewCurrent: boolean;
  pairingApprovalConfirmed: boolean;
  setActionError: Dispatch<SetStateAction<string | null>>;
  setActionMessage: Dispatch<SetStateAction<string | null>>;
  setBusyAction: Dispatch<SetStateAction<boolean>>;
  setDisplays: Dispatch<SetStateAction<CalendarDisplay[]>>;
  setPairingCode: Dispatch<SetStateAction<string>>;
  setPairingDetails: Dispatch<
    SetStateAction<CalendarDisplayPairingDetails | null>
  >;
  setPairingPolicy: Dispatch<SetStateAction<CalendarDisplayPolicy | null>>;
  setPairingDeviceName: Dispatch<SetStateAction<string>>;
  setPairingPreviewCurrent: Dispatch<SetStateAction<boolean>>;
  setPairingApprovalConfirmed: Dispatch<SetStateAction<boolean>>;
};

export function useCalendarDisplayManagementActions(c: Context) {
  const lookupSequence = useRef(0);

  async function lookupPairing(policy?: CalendarDisplayPolicy): Promise<void> {
    const sequence = ++lookupSequence.current;
    c.setBusyAction(true);
    c.setActionError(null);
    try {
      const details = await apiClient.calendarDisplayPairLookup({
        user_code: c.pairingCode,
        ...(policy ? { policy } : {}),
      });
      if (sequence !== lookupSequence.current) return;
      c.setPairingDetails(details);
      c.setPairingPolicy(details.preview.policy);
      c.setPairingDeviceName(details.device_name);
      c.setPairingPreviewCurrent(true);
      c.setPairingApprovalConfirmed(false);
      c.setActionMessage(
        `Code matched ${details.device_name}. Review the exact safe preview before approval.`,
      );
    } catch (error: unknown) {
      if (sequence !== lookupSequence.current) return;
      c.setPairingPreviewCurrent(false);
      c.setActionError(
        `Could not find that display code: ${formatApiError(error)}`,
      );
    } finally {
      if (sequence === lookupSequence.current) c.setBusyAction(false);
    }
  }

  async function refreshPairingPreview(): Promise<void> {
    if (!c.pairingPolicy) return;
    await lookupPairing(c.pairingPolicy);
  }

  async function approvePairing(): Promise<void> {
    if (
      !c.pairingDetails ||
      !c.pairingPreviewCurrent ||
      !c.pairingApprovalConfirmed ||
      !c.pairingDeviceName.trim()
    )
      return;
    c.setBusyAction(true);
    c.setActionError(null);
    try {
      const details = c.pairingDetails;
      const approved = await apiClient.calendarDisplayApprove(
        details.pairing_id,
        {
          operation_id: calendarOperationId("display-approve"),
          expected_challenge: details.expected_challenge,
          device_name: c.pairingDeviceName.trim(),
          policy: details.preview.policy,
        },
      );
      c.setDisplays((current) => [
        ...current.filter(({ id }) => id !== approved.result.id),
        approved.result,
      ]);
      c.setPairingDetails(null);
      c.setPairingPolicy(null);
      c.setPairingCode("");
      c.setPairingApprovalConfirmed(false);
      c.setActionMessage("Display approved with the exact previewed policy.");
    } catch (error: unknown) {
      c.setPairingPreviewCurrent(false);
      c.setPairingApprovalConfirmed(false);
      c.setActionError(
        `Could not approve display: ${formatApiError(error)}. Refresh the preview before retrying.`,
      );
    } finally {
      c.setBusyAction(false);
    }
  }

  async function revokeDisplay(display: CalendarDisplay): Promise<void> {
    if (
      !window.confirm(
        `Revoke ${display.name}? It will clear on its next refresh.`,
      )
    )
      return;
    c.setBusyAction(true);
    c.setActionError(null);
    try {
      const revoked = await apiClient.calendarDisplayRevoke(display.id, {
        operation_id: calendarOperationId("display-revoke"),
        expected_version: display.version,
      });
      c.setDisplays((current) =>
        current.map((item) => (item.id === display.id ? revoked.result : item)),
      );
      c.setActionMessage(`${display.name} revoked.`);
    } catch (error: unknown) {
      c.setActionError(`Could not revoke display: ${formatApiError(error)}`);
    } finally {
      c.setBusyAction(false);
    }
  }

  async function updateDisplay(
    display: CalendarDisplay,
    changes: { name: string; policy: CalendarDisplayPolicy },
  ): Promise<void> {
    c.setBusyAction(true);
    c.setActionError(null);
    try {
      const updated = await apiClient.calendarDisplayUpdate(display.id, {
        operation_id: calendarOperationId("display-update"),
        expected_version: display.version,
        name: changes.name.trim(),
        policy: changes.policy,
      });
      c.setDisplays((current) =>
        current.map((item) => (item.id === display.id ? updated.result : item)),
      );
      c.setActionMessage(`${updated.result.name} settings updated.`);
    } catch (error: unknown) {
      c.setActionError(`Could not update display: ${formatApiError(error)}`);
    } finally {
      c.setBusyAction(false);
    }
  }

  return {
    approvePairing,
    lookupPairing: () => lookupPairing(),
    refreshPairingPreview,
    revokeDisplay,
    updateDisplay,
  };
}
