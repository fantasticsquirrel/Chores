import type {
  AuthSessionResponse,
  DirectAlertModule,
  DirectAlertSnapshot,
} from "../../../api/models";

export const bindingPattern = /^[a-f0-9]{64}$/;
const keyPattern = /^[a-f0-9]{64}$/;

export class DirectRevocationError extends Error {}

export function isDirectModule(value: unknown): value is DirectAlertModule {
  return value === "calendar" || value === "chores";
}

export function checkedSnapshot(
  value: DirectAlertSnapshot,
  session: AuthSessionResponse,
): DirectAlertSnapshot {
  if (
    value &&
    value.version === 1 &&
    (value.user_id !== session.user.id || value.household_id !== session.user.household_id)
  ) throw new DirectRevocationError("Direct alert actor changed");
  if (
    !value ||
    value.version !== 1 ||
    value.user_id !== session.user.id ||
    value.household_id !== session.user.household_id ||
    !bindingPattern.test(value.binding) ||
    !Number.isSafeInteger(value.now_ms) ||
    !Number.isSafeInteger(value.valid_until_ms) ||
    value.valid_until_ms <= value.now_ms ||
    value.valid_until_ms - value.now_ms > 86_400_000 ||
    !Array.isArray(value.enabled) ||
    value.enabled.some((module) => !isDirectModule(module)) ||
    new Set(value.enabled).size !== value.enabled.length ||
    !Array.isArray(value.alerts) ||
    value.alerts.length > 256 ||
    value.alerts.some((alert) =>
      !alert ||
      !keyPattern.test(alert.key) ||
      !isDirectModule(alert.module) ||
      !Number.isSafeInteger(alert.due_ms) ||
      !Number.isSafeInteger(alert.expires_ms) ||
      alert.expires_ms <= alert.due_ms
    ) ||
    new Set(value.alerts.map((alert) => alert.key)).size !== value.alerts.length
  ) throw new Error("Invalid direct snapshot");
  return value;
}
