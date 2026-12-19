import type {
  CalendarDisplayPairingDetails,
  CalendarDisplayPolicy,
  CalendarMember,
} from "@family-manager/family-api";
import { useRef, type ReactElement } from "react";

import { CalendarDisplayPolicyEditor } from "./CalendarDisplayPolicyEditor";
import { useCalendarDialogFocus } from "./useCalendarDialogFocus";

type Props = {
  details: CalendarDisplayPairingDetails;
  policy: CalendarDisplayPolicy;
  deviceName: string;
  previewCurrent: boolean;
  approvalConfirmed: boolean;
  members: CalendarMember[];
  busy: boolean;
  onCancel: () => void;
  onPolicyChange: (policy: CalendarDisplayPolicy) => void;
  onDeviceNameChange: (name: string) => void;
  onRefreshPreview: () => void;
  onApprovalConfirmedChange: (confirmed: boolean) => void;
  onApprove: () => void;
};

export function CalendarPairingPreview(props: Props): ReactElement {
  const { details } = props;
  const dialogRef = useRef<HTMLDivElement>(null);
  useCalendarDialogFocus(dialogRef, props.onCancel);
  return (
    <div
      ref={dialogRef}
      className="calendar-pair-preview"
      role="dialog"
      aria-modal="true"
      aria-label="Approve display"
      tabIndex={-1}
    >
      <div>
        <p className="calendar-eyebrow">Exact safe display preview</p>
        <h2>{details.device_name}</h2>
        <p>
          Code {details.code} · expires{" "}
          {new Date(details.expires_at).toLocaleTimeString()}
        </p>
        <label className="calendar-field">
          Approved device name{" "}
          <input
            value={props.deviceName}
            maxLength={80}
            disabled={props.busy}
            onChange={(event) => props.onDeviceNameChange(event.target.value)}
          />
        </label>
        <CalendarDisplayPolicyEditor
          policy={props.policy}
          members={props.members}
          disabled={props.busy}
          onChange={props.onPolicyChange}
        />
        {!props.previewCurrent ? (
          <p role="alert">
            Settings changed. Refresh the preview before approval; the prior
            result will not be approved.
          </p>
        ) : null}
        <button
          type="button"
          disabled={props.busy || props.previewCurrent}
          onClick={props.onRefreshPreview}
        >
          Refresh exact preview
        </button>
        {props.previewCurrent ? (
          <div className="calendar-pair-preview__feed">
            {details.preview.items.length === 0 ? (
              <p>No publishable items in this preview.</p>
            ) : (
              details.preview.items.map((item) => (
                <article key={item.id}>
                  <strong>{item.safe_label}</strong>
                  <span>
                    {item.start.replace("T", " ")} to{" "}
                    {item.end.replace("T", " ")}
                  </span>
                </article>
              ))
            )}
          </div>
        ) : (
          <p role="status">
            The prior preview is hidden until refresh completes.
          </p>
        )}
        <p>
          Only these safe labels, times and aggregate counts can reach this
          device. Account access, attendance, notes and addresses stay out.
        </p>
        <label>
          <input
            type="checkbox"
            checked={props.approvalConfirmed}
            disabled={props.busy || !props.previewCurrent}
            onChange={(event) =>
              props.onApprovalConfirmedChange(event.target.checked)
            }
          />{" "}
          I checked this code, approved device name and exact preview
        </label>
        <div className="calendar-dialog__actions">
          <button type="button" onClick={props.onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="calendar-primary-button"
            disabled={
              props.busy ||
              !props.previewCurrent ||
              !props.approvalConfirmed ||
              !props.deviceName.trim()
            }
            onClick={props.onApprove}
          >
            Approve this exact display
          </button>
        </div>
      </div>
    </div>
  );
}
