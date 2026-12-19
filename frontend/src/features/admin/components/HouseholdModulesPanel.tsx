import type { ReactElement } from "react";

import type { HouseholdModuleAccess } from "../../../api";
import type { FamilyModuleKey } from "../../../modules/registry";
import { Button, Card, InlineNotice } from "../../../ui";

type HouseholdModulesPanelProps = {
  actionError: string | null;
  actionMessage: string | null;
  error: string | null;
  loading: boolean;
  modules: HouseholdModuleAccess[];
  onRetry: () => void;
  onToggle: (module: HouseholdModuleAccess) => Promise<void>;
  pendingKey: FamilyModuleKey | null;
};

export function HouseholdModulesPanel({
  actionError,
  actionMessage,
  error,
  loading,
  modules,
  onRetry,
  onToggle,
  pendingKey,
}: HouseholdModulesPanelProps): ReactElement {
  return (
    <Card className="dashboard-panel">
      <h2>Household Module Toggles</h2>
      <p>
        These controls affect everyone in the household. Per-user access can
        still be limited below.
      </p>
      {loading ? (
        <p role="status">Loading household module toggles...</p>
      ) : null}
      {error !== null ? (
        <>
          <InlineNotice variant="error">
            Could not load household module toggles: {error}
          </InlineNotice>
          <Button type="button" onClick={onRetry}>
            Retry household modules
          </Button>
        </>
      ) : null}
      {actionError !== null ? (
        <InlineNotice variant="error">
          Could not update household module: {actionError}
        </InlineNotice>
      ) : null}
      {actionMessage !== null ? (
        <p role="status" aria-live="polite">
          {actionMessage}
        </p>
      ) : null}
      {!loading && error === null ? (
        <ul className="admin-module-list" aria-label="Household module toggles">
          {modules.map((module) => {
            const pilotActivationLocked =
              module.key === "calendar" && !module.enabled;
            const locked = !module.can_disable || pilotActivationLocked;
            const pending = pendingKey !== null;
            const pilotExplanationId = pilotActivationLocked
              ? "calendar-pilot-activation-explanation"
              : undefined;
            return (
              <li key={module.key} className="admin-module">
                <h3>{module.name}</h3>
                <button
                  type="button"
                  role="switch"
                  aria-label={`${module.name} household module`}
                  aria-checked={module.enabled}
                  aria-describedby={pilotExplanationId}
                  disabled={locked || pending}
                  className="admin-module-switch"
                  onClick={() => void onToggle(module)}
                >
                  {pendingKey === module.key
                    ? "Saving…"
                    : module.enabled
                      ? "On"
                      : "Off"}
                  <span aria-hidden="true" className="admin-switch-track" />
                </button>
                <div className="admin-module-description">
                  <p>{module.description}</p>
                  {pilotActivationLocked ? (
                    <p id={pilotExplanationId}>
                      Only the platform owner can enable Calendar during the
                      pilot.
                    </p>
                  ) : locked ? (
                    <p>
                      Required for household administration; it cannot be
                      disabled.
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Card>
  );
}
