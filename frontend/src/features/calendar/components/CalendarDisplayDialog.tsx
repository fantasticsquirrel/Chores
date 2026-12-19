import type {
  CalendarDisplay,
  CalendarDisplayPolicy,
  CalendarMember,
} from "@family-manager/family-api";
import { useEffect, useState, type ReactElement } from "react";

import { CalendarDialog } from "./CalendarDialog";
import { CalendarDisplayPolicyEditor } from "./CalendarDisplayPolicyEditor";

type Props = {
  displays: CalendarDisplay[];
  pairingCode: string;
  busy: boolean;
  members: CalendarMember[];
  onClose: () => void;
  onPairingCodeChange: (value: string) => void;
  onLookup: () => void;
  onRevoke: (display: CalendarDisplay) => void;
  onUpdate: (
    display: CalendarDisplay,
    changes: { name: string; policy: CalendarDisplayPolicy },
  ) => void;
  onOpenFocus: () => void;
};

function ManagedDisplay({
  display,
  members,
  busy,
  onUpdate,
  onRevoke,
}: {
  display: CalendarDisplay;
  members: CalendarMember[];
  busy: boolean;
  onUpdate: Props["onUpdate"];
  onRevoke: Props["onRevoke"];
}): ReactElement {
  const [name, setName] = useState(display.name);
  const [policy, setPolicy] = useState(display.policy);
  useEffect(() => {
    setName(display.name);
    setPolicy(display.policy);
  }, [display]);
  return (
    <li>
      <section aria-label={`Settings for ${display.name}`}>
        <h4>{display.name}</h4>
        <p>
          {display.status} · policy version {display.policy_version} · last
          contact{" "}
          {display.last_contact_at
            ? new Date(display.last_contact_at).toLocaleString()
            : "never"}
        </p>
        {display.status !== "revoked" ? (
          <>
            <label className="calendar-field">
              Approved device name{" "}
              <input
                value={name}
                maxLength={80}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <CalendarDisplayPolicyEditor
              policy={policy}
              members={members}
              disabled={busy}
              onChange={setPolicy}
            />
            <div className="calendar-inline-actions">
              <button
                type="button"
                disabled={busy || !name.trim()}
                onClick={() => onUpdate(display, { name, policy })}
              >
                Save display settings
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onRevoke(display)}
              >
                Revoke
              </button>
            </div>
          </>
        ) : null}
      </section>
    </li>
  );
}

export function CalendarDisplayDialog(props: Props): ReactElement {
  return (
    <CalendarDialog
      title="Display controls"
      eyebrow="Kitchen & shared screens"
      onClose={props.onClose}
      className="calendar-dialog--wide"
    >
      <div className="calendar-settings-grid">
        <section>
          <h3>Personal focus mode</h3>
          <p>
            This signed-in view uses your personal permissions. Pair a separate
            signed-out display for a shared screen.
          </p>
          <button type="button" onClick={props.onOpenFocus}>
            Open focus mode
          </button>
        </section>
        <section>
          <h3>Pair a separate display</h3>
          <p>Enter the matching code shown on the signed-out display.</p>
          <label className="calendar-field">
            Pairing code{" "}
            <input
              value={props.pairingCode}
              autoComplete="off"
              maxLength={8}
              onChange={(event) =>
                props.onPairingCodeChange(
                  event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""),
                )
              }
            />
          </label>
          <button
            type="button"
            disabled={props.busy || props.pairingCode.length !== 8}
            onClick={props.onLookup}
          >
            Preview display
          </button>
        </section>
      </div>
      <section>
        <h3>Paired displays</h3>
        {props.displays.length === 0 ? (
          <p>No shared displays are paired.</p>
        ) : (
          <ul className="calendar-display-list">
            {props.displays.map((display) => (
              <ManagedDisplay
                key={display.id}
                display={display}
                members={props.members}
                busy={props.busy}
                onUpdate={props.onUpdate}
                onRevoke={props.onRevoke}
              />
            ))}
          </ul>
        )}
      </section>
    </CalendarDialog>
  );
}
