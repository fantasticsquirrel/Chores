import type { ReactElement } from "react";

import type { HouseholdModuleAccess, UserModuleAccess } from "../../../api";
import { familyModules, type FamilyModuleKey } from "../../../modules/registry";
import { Button, Card, InlineNotice } from "../../../ui";
import { hasModule, isLastAdminAccess } from "../lib/moduleAccess";

const roleLabels = {
  PARENT_ADMIN: "Parent admin",
  PARENT: "Parent",
  CHILD: "Child",
};

type UserModuleAccessPanelProps = {
  actionError: string | null;
  actionMessage: string | null;
  error: string | null;
  householdError: string | null;
  householdLoading: boolean;
  householdModules: HouseholdModuleAccess[];
  loading: boolean;
  onToggle: (
    user: UserModuleAccess,
    moduleKey: FamilyModuleKey,
  ) => Promise<void>;
  users: UserModuleAccess[];
};

export function UserModuleAccessPanel({
  actionError,
  actionMessage,
  error,
  householdError,
  householdLoading,
  householdModules,
  loading,
  onToggle,
  users,
}: UserModuleAccessPanelProps): ReactElement {
  return (
    <Card className="dashboard-panel">
      <h2>Module Access Matrix</h2>
      <p>
        Individual user access: these controls affect only the named person.
        They cannot enable a module that is off for the household.
      </p>
      {loading ? <p>Loading module access...</p> : null}
      {error !== null ? (
        <InlineNotice variant="error">
          Could not load module access: {error}
        </InlineNotice>
      ) : null}
      {actionError !== null ? (
        <InlineNotice variant="error">
          Could not update module access: {actionError}
        </InlineNotice>
      ) : null}
      {actionMessage !== null ? (
        <InlineNotice>{actionMessage}</InlineNotice>
      ) : null}

      {!loading && error === null ? (
        <ul className="admin-access-list" aria-label="User module access list">
          {users.map((user) => (
            <li key={user.id} className="admin-access-row">
              <div className="admin-account">
                <h3>{user.email}</h3>
                <span>
                  {roleLabels[user.role]}
                  {user.child_id ? ` · child ${user.child_id}` : ""}
                </span>
              </div>
              <div
                role="group"
                className="admin-access-controls"
                aria-label={`Module access for ${user.email}`}
              >
                {familyModules.map((module) => {
                  const enabled = hasModule(user, module.key);
                  const householdStateUnavailable =
                    householdLoading || householdError !== null;
                  const globallyDisabled = householdModules.some(
                    (row) => row.key === module.key && !row.enabled,
                  );
                  const disabled =
                    householdStateUnavailable ||
                    globallyDisabled ||
                    isLastAdminAccess(users, user, module.key);
                  return (
                    <Button
                      key={module.key}
                      type="button"
                      variant="secondary"
                      aria-pressed={enabled}
                      disabled={disabled}
                      title={
                        householdStateUnavailable
                          ? "Household module state is unavailable; retry before changing user access."
                          : globallyDisabled
                            ? "This module is disabled for the whole household."
                            : disabled
                              ? "At least one admin must keep Admin access."
                              : undefined
                      }
                      onClick={() => void onToggle(user, module.key)}
                    >
                      {householdStateUnavailable
                        ? "Household state unavailable"
                        : globallyDisabled
                          ? "Globally off"
                          : enabled
                            ? "✓"
                            : "—"}{" "}
                      {module.label}
                    </Button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
