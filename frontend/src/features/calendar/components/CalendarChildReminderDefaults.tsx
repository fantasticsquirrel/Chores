import type {
  CalendarChildReminderDefaults as ChildDefaults,
  CalendarChildReminderRuleTime,
  CalendarMember,
} from "@family-manager/family-api";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";

import { ApiClientError, apiClient } from "../../../api";
import { useAuth } from "../../../auth/useAuth";
import { formatApiError } from "../../../lib/errors";
import { calendarOperationId } from "../lib/calendarPageHelpers";

function RuleTimes({
  childName,
  group,
  rules,
  disabled,
  optedOut,
  onChange,
}: {
  childName: string;
  group: "timed" | "all-day";
  rules: CalendarChildReminderRuleTime[];
  disabled: boolean;
  optedOut: boolean;
  onChange: (rules: CalendarChildReminderRuleTime[]) => void;
}): ReactElement {
  const update = (
    index: number,
    patch: Partial<CalendarChildReminderRuleTime>,
  ) =>
    onChange(
      rules.map((rule, position) =>
        position === index ? { ...rule, ...patch } : rule,
      ),
    );
  return (
    <fieldset>
      <legend>
        {group === "timed" ? "Timed defaults" : "All-day defaults"}
      </legend>
      {optedOut ? <p>{childName} has turned off this default.</p> : null}
      {!optedOut && rules.length === 0 ? (
        <p>No editable default time.</p>
      ) : null}
      {rules.map((rule, index) => {
        const label = `${childName} ${group} reminder ${index + 1}`;
        if (rule.kind === "offset") {
          return (
            <div className="calendar-inline-actions" key={rule.id ?? label}>
              <label className="calendar-field">
                Amount
                <input
                  aria-label={`${label} amount`}
                  disabled={disabled}
                  min={0}
                  type="number"
                  value={rule.amount ?? ""}
                  onChange={(event) =>
                    update(index, { amount: Number(event.target.value) })
                  }
                />
              </label>
              <label className="calendar-field">
                Unit
                <select
                  aria-label={`${label} unit`}
                  disabled={disabled}
                  value={rule.unit}
                  onChange={(event) =>
                    update(index, {
                      unit: event.target
                        .value as CalendarChildReminderRuleTime["unit"],
                    })
                  }
                >
                  <option value="minutes">Minutes</option>
                  <option value="hours">Hours</option>
                  <option value="days">Days</option>
                  <option value="weeks">Weeks</option>
                </select>
              </label>
            </div>
          );
        }
        if (rule.kind === "local_time") {
          return (
            <label className="calendar-field" key={rule.id ?? label}>
              Local time
              <input
                aria-label={`${label} local time`}
                disabled={disabled}
                type="time"
                value={rule.local_time ?? ""}
                onChange={(event) =>
                  update(index, { local_time: event.target.value })
                }
              />
            </label>
          );
        }
        return (
          <p key={rule.id ?? label}>
            {rule.kind === "at_start" ? "At start" : "Time to leave"} has no
            adjustable time.
          </p>
        );
      })}
    </fieldset>
  );
}

function validRules(rules: CalendarChildReminderRuleTime[]): boolean {
  return rules.every((rule) => {
    if (rule.kind === "offset")
      return (
        Number.isInteger(rule.amount) && (rule.amount ?? -1) >= 0 && !!rule.unit
      );
    if (rule.kind === "local_time")
      return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.local_time ?? "");
    return true;
  });
}

export function CalendarChildReminderDefaults(): ReactElement | null {
  const { user, manageableModuleKeys } = useAuth();
  const enabled =
    (user?.role === "PARENT" || user?.role === "PARENT_ADMIN") &&
    manageableModuleKeys.includes("calendar");
  const [children, setChildren] = useState<CalendarMember[]>([]);
  const [defaults, setDefaults] = useState<ChildDefaults | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const generation = useRef(0);
  const attempt = useRef<{ signature: string; operationId: string } | null>(
    null,
  );
  const sessionKey = `${user?.household_id ?? "none"}:${user?.id ?? "none"}`;

  useEffect(() => {
    const owner = ++generation.current;
    setChildren([]);
    setDefaults(null);
    setError(null);
    setNotice(null);
    attempt.current = null;
    if (!enabled) return;
    const controller = new AbortController();
    void apiClient
      .calendarMembers({ signal: controller.signal })
      .then((response) => {
        if (owner !== generation.current) return;
        setChildren(
          response.members.filter(
            (member) => member.kind === "child" && member.can_schedule,
          ),
        );
      })
      .catch((caught: unknown) => {
        if (
          owner === generation.current &&
          (caught as { name?: string }).name !== "AbortError"
        )
          setError(`Could not load child defaults: ${formatApiError(caught)}`);
      });
    return () => {
      generation.current += 1;
      controller.abort();
    };
  }, [enabled, sessionKey]);

  const load = useCallback(async (memberId: string, conflict = false) => {
    const owner = ++generation.current;
    setDefaults(null);
    setBusy(true);
    setError(null);
    setNotice(null);
    attempt.current = null;
    try {
      const response = await apiClient.calendarChildReminderDefaults(memberId);
      if (owner !== generation.current) return;
      setDefaults(response.defaults);
      if (conflict)
        setNotice("Default times changed elsewhere. Latest times are shown.");
    } catch (caught) {
      if (owner !== generation.current) return;
      setDefaults(null);
      const unavailable =
        caught instanceof ApiClientError && [403, 404].includes(caught.status);
      setError(
        unavailable
          ? "Reminder defaults are unavailable for this child."
          : `Could not load child defaults: ${formatApiError(caught)}`,
      );
    } finally {
      if (owner === generation.current) setBusy(false);
    }
  }, []);

  async function save(): Promise<void> {
    if (!defaults || busy) return;
    const changes = {
      default_timed_rules: defaults.default_timed_rules,
      default_all_day_rules: defaults.default_all_day_rules,
    };
    const signature = JSON.stringify({
      memberId: defaults.member_id,
      version: defaults.version,
      changes,
    });
    if (attempt.current?.signature !== signature)
      attempt.current = {
        signature,
        operationId: calendarOperationId("child-reminder-defaults"),
      };
    const owner = ++generation.current;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await apiClient.calendarChildReminderDefaultsUpdate(
        defaults.member_id,
        {
          operation_id: attempt.current.operationId,
          expected_version: defaults.version,
          changes,
        },
      );
      if (owner !== generation.current) return;
      attempt.current = null;
      setDefaults(response.result);
      setNotice(`${response.result.display_name}'s default times were saved.`);
    } catch (caught) {
      if (owner !== generation.current) return;
      if (caught instanceof ApiClientError && caught.status === 409) {
        await load(defaults.member_id, true);
        return;
      }
      if (
        caught instanceof ApiClientError &&
        [403, 404].includes(caught.status)
      )
        setDefaults(null);
      setError(`Could not save child defaults: ${formatApiError(caught)}`);
    } finally {
      if (owner === generation.current) setBusy(false);
    }
  }

  if (!enabled) return null;
  const valid =
    defaults !== null &&
    validRules(defaults.default_timed_rules) &&
    validRules(defaults.default_all_day_rules);
  return (
    <fieldset>
      <legend>Child default times</legend>
      <p>
        Times only. Each child keeps control of channels, opt-outs, and quiet
        hours.
      </p>
      <div className="calendar-inline-actions">
        {children.map((child) => (
          <button
            key={child.id}
            type="button"
            disabled={busy}
            onClick={() => void load(child.id)}
          >
            Edit {child.display_name} defaults
          </button>
        ))}
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {defaults ? (
        <div className="calendar-form-stack">
          <h4>{defaults.display_name}</h4>
          <RuleTimes
            childName={defaults.display_name}
            disabled={busy}
            group="timed"
            optedOut={defaults.timed_opted_out}
            rules={defaults.default_timed_rules}
            onChange={(default_timed_rules) =>
              setDefaults((current) =>
                current ? { ...current, default_timed_rules } : current,
              )
            }
          />
          <RuleTimes
            childName={defaults.display_name}
            disabled={busy}
            group="all-day"
            optedOut={defaults.all_day_opted_out}
            rules={defaults.default_all_day_rules}
            onChange={(default_all_day_rules) =>
              setDefaults((current) =>
                current ? { ...current, default_all_day_rules } : current,
              )
            }
          />
          <button
            type="button"
            disabled={busy || !valid}
            onClick={() => void save()}
          >
            Save {defaults.display_name} default times
          </button>
        </div>
      ) : null}
    </fieldset>
  );
}
