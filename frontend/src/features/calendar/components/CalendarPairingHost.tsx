import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { CalendarPairingPreview } from "./CalendarPairingPreview";

export function CalendarPairingHost({ model }: { model: CalendarPageModel }) {
  if (!model.pairingDetails || !model.canManage) return null;
  return (
    <CalendarPairingPreview
      details={model.pairingDetails}
      policy={model.pairingPolicy ?? model.pairingDetails.preview.policy}
      deviceName={model.pairingDeviceName}
      previewCurrent={model.pairingPreviewCurrent}
      approvalConfirmed={model.pairingApprovalConfirmed}
      members={model.members}
      busy={model.busyAction}
      onCancel={() => model.setPairingDetails(null)}
      onPolicyChange={(policy) => {
        model.setPairingPolicy(policy);
        model.setPairingPreviewCurrent(false);
        model.setPairingApprovalConfirmed(false);
      }}
      onDeviceNameChange={(name) => {
        model.setPairingDeviceName(name);
        model.setPairingApprovalConfirmed(false);
      }}
      onRefreshPreview={() => void model.refreshPairingPreview()}
      onApprovalConfirmedChange={model.setPairingApprovalConfirmed}
      onApprove={() => void model.approvePairing()}
    />
  );
}
