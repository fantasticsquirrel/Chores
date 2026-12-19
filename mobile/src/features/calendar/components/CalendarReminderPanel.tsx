import type { CalendarReminderPreferences } from "@family-manager/family-api/models/calendar";
import { useCallback, useEffect, useRef, useState } from "react";
import { Switch, Text, TextInput, View } from "react-native";

import { apiClient, ApiClientError } from "../../../api/client";
import { ActionButton } from "../../../components/ActionButton";
import { FieldLabel } from "../../../components/FieldLabel";
import { InlineNotice } from "../../../components/InlineNotice";
import { SectionCard } from "../../../components/SectionCard";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { formatError } from "../../../utils/format";
import {
  calendarReminderValidation,
  changeCalendarReminderChannel,
  editableCalendarReminderChanges,
} from "../lib/calendarReminderPreferences";
import { operationId } from "../lib/calendarPresentation";
import { CalendarReminderRuleList } from "./CalendarReminderRules";
import { CalendarChildReminderDefaults } from "./CalendarChildReminderDefaults";

const BOOLEAN_FIELDS = [
  "invitations",
  "upcoming",
  "request_decisions",
  "changes",
  "cancellations",
  "conflict_alerts",
  "morning_digest",
  "weekly_digest",
] as const;

function Toggle({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={formStyles.selectableRow}>
      <Text style={formStyles.rowTitle}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        disabled={disabled}
        onValueChange={onChange}
        value={value}
      />
    </View>
  );
}

export function CalendarReminderPanel({
  canManageSupervised = false,
  onClose,
}: {
  canManageSupervised?: boolean;
  onClose: () => void;
}) {
  const [preferences, setPreferences] =
    useState<CalendarReminderPreferences | null>(null);
  const [server, setServer] = useState<CalendarReminderPreferences | null>(
    null,
  );
  const [nextAlert, setNextAlert] = useState<{
    at: string;
    channel: string;
    state: string;
  } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);
  const request = useRef(0);
  const auth = useRef(apiClient.authenticationGeneration);
  const saveAttempt = useRef<{ signature: string; operationId: string } | null>(
    null,
  );

  const current = useCallback(
    (id: number) =>
      alive.current &&
      request.current === id &&
      auth.current === apiClient.authenticationGeneration,
    [],
  );
  const load = useCallback(
    async (conflict = false) => {
      const id = ++request.current;
      setBusy(true);
      setError(null);
      try {
        const response = await apiClient.calendarReminderPreferences();
        if (!current(id)) return;
        setPreferences(response.preferences);
        setServer(response.preferences);
        saveAttempt.current = null;
        setNextAlert(response.next_alert ?? null);
        if (conflict)
          setNotice(
            "Settings changed elsewhere. The latest settings are shown.",
          );
      } catch (caught) {
        if (current(id)) setError(formatError(caught));
      } finally {
        if (current(id)) setBusy(false);
      }
    },
    [current],
  );

  useEffect(() => {
    alive.current = true;
    void load();
    const unsubscribe = apiClient.subscribeAuthentication(() => {
      request.current += 1;
      setPreferences(null);
      setServer(null);
    });
    return () => {
      alive.current = false;
      request.current += 1;
      unsubscribe();
    };
  }, [load]);

  const change = (patch: Partial<CalendarReminderPreferences>) => {
    setNotice(null);
    setPreferences((old) => (old ? { ...old, ...patch } : old));
  };
  async function save() {
    if (!preferences || busy) return;
    const validation = calendarReminderValidation(preferences);
    if (validation) {
      setError(validation);
      return;
    }
    const changes = editableCalendarReminderChanges(preferences);
    const signature = JSON.stringify({
      expectedVersion: preferences.version,
      changes,
    });
    if (saveAttempt.current?.signature !== signature)
      saveAttempt.current = {
        signature,
        operationId: operationId("reminders"),
      };
    const id = ++request.current;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await apiClient.calendarReminderPreferencesUpdate({
        operation_id: saveAttempt.current.operationId,
        expected_version: preferences.version,
        changes,
      });
      if (!current(id)) return;
      saveAttempt.current = null;
      setPreferences(response.result);
      setServer(response.result);
      setNotice("Calendar reminder settings saved.");
    } catch (caught) {
      if (!current(id)) return;
      if (caught instanceof ApiClientError && caught.status === 409) {
        await load(true);
        return;
      }
      setError(formatError(caught));
    } finally {
      if (current(id)) setBusy(false);
    }
  }
  const dirty =
    preferences &&
    server &&
    JSON.stringify(preferences) !== JSON.stringify(server);
  const validation = preferences
    ? calendarReminderValidation(preferences)
    : null;
  const channel = (name: "browser_push" | "native_push") =>
    preferences?.channel_states.find((entry) => entry.channel === name);
  return (
    <SectionCard
      title="Calendar reminders"
      subtitle="Personal inbox, browser, and native channels stay separate."
    >
      {busy && !preferences ? (
        <Text style={shellStyles.mutedText}>
          Loading reminder preferences...
        </Text>
      ) : null}
      {error ? <InlineNotice tone="error" message={error} /> : null}
      {notice ? <InlineNotice tone="success" message={notice} /> : null}
      <CalendarChildReminderDefaults enabled={canManageSupervised} />
      {dirty ? (
        <Text accessibilityLiveRegion="polite" style={shellStyles.mutedText}>
          Unsaved reminder changes
        </Text>
      ) : null}
      {preferences ? (
        <>
          {nextAlert ? (
            <Text style={shellStyles.mutedText}>
              Next alert: {new Date(nextAlert.at).toLocaleString()} ·{" "}
              {nextAlert.channel.replaceAll("_", " ")} ·{" "}
              {nextAlert.state.replaceAll("_", " ")}
            </Text>
          ) : (
            <Text style={shellStyles.mutedText}>
              No upcoming alert is scheduled.
            </Text>
          )}
          <CalendarReminderRuleList
            disabled={busy}
            label="Timed defaults"
            rules={preferences.default_timed_rules}
            onChange={(default_timed_rules) => change({ default_timed_rules })}
          />
          <CalendarReminderRuleList
            disabled={busy}
            label="All-day defaults"
            rules={preferences.default_all_day_rules}
            onChange={(default_all_day_rules) =>
              change({ default_all_day_rules })
            }
          />
          <FieldLabel label="Category overrides" />
          {preferences.categories.map((category, index) => (
            <View key={`${index}:${category.tag}`}>
              <TextInput
                accessibilityLabel={`Category ${index + 1} tag`}
                editable={!busy}
                maxLength={64}
                onChangeText={(tag) =>
                  change({
                    categories: preferences.categories.map((old, at) =>
                      at === index ? { ...old, tag } : old,
                    ),
                  })
                }
                placeholder="sports"
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                value={category.tag}
              />
              <CalendarReminderRuleList
                disabled={busy}
                label={`Category ${index + 1}`}
                rules={category.rules}
                onChange={(rules) =>
                  change({
                    categories: preferences.categories.map((old, at) =>
                      at === index ? { ...old, rules } : old,
                    ),
                  })
                }
              />
              <ActionButton
                compact
                disabled={busy}
                label={`Remove category ${index + 1}`}
                onPress={() =>
                  change({
                    categories: preferences.categories.filter(
                      (_, at) => at !== index,
                    ),
                  })
                }
                variant="danger"
              />
            </View>
          ))}
          <ActionButton
            disabled={busy || preferences.categories.length >= 50}
            label="Add category override"
            onPress={() =>
              change({
                categories: [
                  ...preferences.categories,
                  { tag: "", rules: [{ kind: "none", channels: ["in_app"] }] },
                ],
              })
            }
            variant="secondary"
          />
          {BOOLEAN_FIELDS.map((field) => (
            <Toggle
              key={field}
              disabled={busy}
              label={field.replaceAll("_", " ")}
              value={preferences[field]}
              onChange={(value) => change({ [field]: value })}
            />
          ))}
          <Toggle
            disabled={busy}
            label="Quiet hours"
            value={preferences.quiet_hours.enabled}
            onChange={(enabled) =>
              change({ quiet_hours: { ...preferences.quiet_hours, enabled } })
            }
          />
          {(["start", "end", "timezone"] as const).map((field) => (
            <View key={field}>
              <FieldLabel label={`Quiet hours ${field}`} />
              <TextInput
                accessibilityLabel={`Quiet hours ${field}`}
                autoCapitalize="none"
                editable={!busy}
                onChangeText={(value) =>
                  change({
                    quiet_hours: { ...preferences.quiet_hours, [field]: value },
                  })
                }
                placeholder={field === "timezone" ? "Europe/Berlin" : "HH:MM"}
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                value={preferences.quiet_hours[field]}
              />
            </View>
          ))}
          {(["browser_push", "native_push"] as const).map((name) => {
            const state = channel(name);
            const available =
              state?.state === "enabled" || state?.state === "disabled";
            return (
              <Toggle
                key={name}
                disabled={busy || !available}
                label={`${name.replace("_", " ")} consent`}
                value={state?.state === "enabled"}
                onChange={(enabled) =>
                  setPreferences((old) =>
                    old
                      ? changeCalendarReminderChannel(old, name, enabled)
                      : old,
                  )
                }
              />
            );
          })}
          <Text style={shellStyles.mutedText}>
            Device permission is requested separately from Calendar consent in
            Notifications.
          </Text>
        </>
      ) : null}
      <View style={formStyles.inlineButtons}>
        <ActionButton
          disabled={!preferences || busy || !dirty || validation !== null}
          label="Save reminder preferences"
          onPress={() => void save()}
        />
        <ActionButton label="Done" variant="secondary" onPress={onClose} />
      </View>
    </SectionCard>
  );
}
