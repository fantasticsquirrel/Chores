import type {
  CalendarReminderPreferences,
  CalendarReminderPreferencesResponse,
  ReminderRule,
} from "@family-manager/family-api";
import { useEffect, useState, type ReactElement } from "react";

import { apiClient } from "../../../api";
import {
  calendarReminderPreferencesValid,
  changeReminderRuleKind,
  isReminderChannel,
  isReminderOffsetUnit,
  isReminderRuleKind,
  MAX_CALENDAR_REMINDER_RULES,
  newReminderRule,
} from "../lib/calendarReminderPreferences";
import { CalendarChildReminderDefaults } from "./CalendarChildReminderDefaults";

type Props = {
  preferences: CalendarReminderPreferences;
  busy: boolean;
  onPreferenceChange: (changes: Partial<CalendarReminderPreferences>) => void;
  onSavePreferences: () => void;
  onSetBrowserPush: (enabled: boolean) => void;
};

const CONSENT_LABELS = {
  invitations: "Invitations",
  upcoming: "Upcoming reminders",
  request_decisions: "Request decisions",
  changes: "Event changes",
  cancellations: "Cancellations",
  conflict_alerts: "Conflict alerts",
  morning_digest: "Morning digest",
  weekly_digest: "Weekly digest",
} as const;

type RuleListProps = {
  label: string;
  prefix: string;
  rules: ReminderRule[];
  onChange: (rules: ReminderRule[]) => void;
};

function RuleList({
  label,
  prefix,
  rules,
  onChange,
}: RuleListProps): ReactElement {
  function update(index: number, rule: ReminderRule): void {
    onChange(
      rules.map((current, position) => (position === index ? rule : current)),
    );
  }

  return (
    <fieldset>
      <legend>{label}</legend>
      {rules.length === 0 ? <p>No reminders configured.</p> : null}
      {rules.map((rule, index) => {
        const ruleLabel = `${prefix} reminder ${index + 1}`;
        return (
          <div
            className="calendar-form-stack"
            key={rule.id ?? `${prefix}-${index}`}
          >
            <label className="calendar-field">
              {ruleLabel} type
              <select
                aria-label={`${ruleLabel} type`}
                value={rule.kind}
                onChange={(event) => {
                  if (isReminderRuleKind(event.target.value))
                    update(
                      index,
                      changeReminderRuleKind(rule, event.target.value),
                    );
                }}
              >
                <option value="none">None</option>
                <option value="at_start">At start</option>
                <option value="offset">Before start</option>
                <option value="local_time">Local clock time</option>
                <option value="time_to_leave">Time to leave</option>
              </select>
            </label>
            {rule.kind === "offset" ? (
              <div className="calendar-inline-actions">
                <label className="calendar-field">
                  Amount
                  <input
                    aria-label={`${ruleLabel} amount`}
                    type="number"
                    min={0}
                    value={rule.amount ?? ""}
                    onChange={(event) =>
                      update(index, {
                        ...rule,
                        amount: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label className="calendar-field">
                  Unit
                  <select
                    aria-label={`${ruleLabel} unit`}
                    value={rule.unit}
                    onChange={(event) => {
                      if (isReminderOffsetUnit(event.target.value))
                        update(index, { ...rule, unit: event.target.value });
                    }}
                  >
                    <option value="minutes">Minutes</option>
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                    <option value="weeks">Weeks</option>
                  </select>
                </label>
              </div>
            ) : null}
            {rule.kind === "local_time" ? (
              <label className="calendar-field">
                Local time
                <input
                  aria-label={`${ruleLabel} local time`}
                  type="time"
                  value={rule.local_time ?? ""}
                  onChange={(event) =>
                    update(index, { ...rule, local_time: event.target.value })
                  }
                />
              </label>
            ) : null}
            <div
              className="calendar-inline-actions"
              aria-label={`${ruleLabel} channels`}
            >
              {(["in_app", "browser_push", "native_push"] as const).map(
                (channel) => (
                  <label key={channel}>
                    <input
                      type="checkbox"
                      aria-label={`${ruleLabel} ${channel.replace(/_/g, " ")}`}
                      checked={rule.channels.includes(channel)}
                      onChange={(event) => {
                        if (!isReminderChannel(channel)) return;
                        update(index, {
                          ...rule,
                          channels: event.target.checked
                            ? [...rule.channels, channel]
                            : rule.channels.filter(
                                (value) => value !== channel,
                              ),
                        });
                      }}
                    />{" "}
                    {channel.replace(/_/g, " ")}
                  </label>
                ),
              )}
            </div>
            <button
              type="button"
              onClick={() =>
                onChange(rules.filter((_, position) => position !== index))
              }
            >
              Remove {ruleLabel.toLowerCase()}
            </button>
          </div>
        );
      })}
      <button
        type="button"
        disabled={rules.length >= MAX_CALENDAR_REMINDER_RULES}
        onClick={() => onChange([...rules, newReminderRule()])}
      >
        Add {prefix.toLowerCase()} reminder
      </button>
    </fieldset>
  );
}

function NextAlert({ version }: { version: number }): ReactElement | null {
  const [next, setNext] =
    useState<CalendarReminderPreferencesResponse["next_alert"]>();
  useEffect(() => {
    const controller = new AbortController();
    void apiClient
      .calendarReminderPreferences({ signal: controller.signal })
      .then((response) => setNext(response.next_alert))
      .catch((error: unknown) => {
        if ((error as { name?: unknown }).name !== "AbortError")
          setNext(undefined);
      });
    return () => controller.abort();
  }, [version]);
  if (!next) return null;
  return (
    <p>
      Next alert: {new Date(next.at).toLocaleString()} ·{" "}
      {next.channel.replace(/_/g, " ")} · {next.state.replace(/_/g, " ")}
    </p>
  );
}

export function CalendarReminderPreferencesSection({
  preferences,
  busy,
  onPreferenceChange,
  onSavePreferences,
  onSetBrowserPush,
}: Props): ReactElement {
  const valid = calendarReminderPreferencesValid(preferences);
  const browserPush = preferences.channel_states.find(
    ({ channel }) => channel === "browser_push",
  );

  return (
    <section>
      <h3>Calendar reminders</h3>
      <NextAlert version={preferences.version} />
      <CalendarChildReminderDefaults />
      <fieldset>
        <legend>Personal alerts</legend>
        {(
          Object.keys(CONSENT_LABELS) as Array<keyof typeof CONSENT_LABELS>
        ).map((key) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={preferences[key]}
              onChange={(event) =>
                onPreferenceChange({ [key]: event.target.checked })
              }
            />{" "}
            {CONSENT_LABELS[key]}
          </label>
        ))}
      </fieldset>
      <RuleList
        label="Default timed reminders"
        prefix="Timed"
        rules={preferences.default_timed_rules}
        onChange={(default_timed_rules) =>
          onPreferenceChange({ default_timed_rules })
        }
      />
      <RuleList
        label="Default all-day reminders"
        prefix="All-day"
        rules={preferences.default_all_day_rules}
        onChange={(default_all_day_rules) =>
          onPreferenceChange({ default_all_day_rules })
        }
      />
      <fieldset>
        <legend>Category overrides</legend>
        {preferences.categories.map((category, index) => (
          <div className="calendar-form-stack" key={`category-${index}`}>
            <label className="calendar-field">
              Category {index + 1} tag
              <input
                aria-label={`Category ${index + 1} tag`}
                value={category.tag}
                maxLength={64}
                onChange={(event) =>
                  onPreferenceChange({
                    categories: preferences.categories.map((value, position) =>
                      position === index
                        ? { ...value, tag: event.target.value }
                        : value,
                    ),
                  })
                }
              />
            </label>
            <RuleList
              label={`Category ${index + 1} reminders`}
              prefix={`Category ${index + 1}`}
              rules={category.rules}
              onChange={(rules) =>
                onPreferenceChange({
                  categories: preferences.categories.map((value, position) =>
                    position === index ? { ...value, rules } : value,
                  ),
                })
              }
            />
            <button
              type="button"
              onClick={() =>
                onPreferenceChange({
                  categories: preferences.categories.filter(
                    (_, position) => position !== index,
                  ),
                })
              }
            >
              Remove category {index + 1}
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={preferences.categories.length >= 50}
          onClick={() =>
            onPreferenceChange({
              categories: [
                ...preferences.categories,
                { tag: "", rules: [newReminderRule()] },
              ],
            })
          }
        >
          Add category override
        </button>
      </fieldset>
      <fieldset>
        <legend>Quiet hours</legend>
        <label>
          <input
            type="checkbox"
            checked={preferences.quiet_hours.enabled}
            onChange={(event) =>
              onPreferenceChange({
                quiet_hours: {
                  ...preferences.quiet_hours,
                  enabled: event.target.checked,
                },
              })
            }
          />{" "}
          Enable quiet hours
        </label>
        {(["start", "end"] as const).map((field) => (
          <label className="calendar-field" key={field}>
            Quiet hours {field}
            <input
              aria-label={`Quiet hours ${field}`}
              type="time"
              value={preferences.quiet_hours[field]}
              onChange={(event) =>
                onPreferenceChange({
                  quiet_hours: {
                    ...preferences.quiet_hours,
                    [field]: event.target.value,
                  },
                })
              }
            />
          </label>
        ))}
        <label className="calendar-field">
          Quiet hours timezone
          <input
            aria-label="Quiet hours timezone"
            value={preferences.quiet_hours.timezone}
            maxLength={64}
            onChange={(event) =>
              onPreferenceChange({
                quiet_hours: {
                  ...preferences.quiet_hours,
                  timezone: event.target.value,
                },
              })
            }
          />
        </label>
      </fieldset>
      <div className="calendar-channel-list">
        {preferences.channel_states.map((channel) => (
          <span key={channel.channel}>
            {channel.channel.replace(/_/g, " ")}:{" "}
            {channel.state.replace(/_/g, " ")}
          </span>
        ))}
      </div>
      <p>
        Browser permission is separate from Calendar choices and Chore alerts.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => onSetBrowserPush(browserPush?.state !== "enabled")}
      >
        {browserPush?.state === "enabled"
          ? "Disable Calendar browser alerts"
          : "Enable Calendar browser alerts"}
      </button>
      {!valid ? (
        <p role="alert">Fix reminder rules and quiet hours before saving.</p>
      ) : null}
      <button
        type="button"
        onClick={onSavePreferences}
        disabled={busy || !valid}
      >
        Save reminder settings
      </button>
    </section>
  );
}
