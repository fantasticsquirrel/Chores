import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";

import { apiClient, ApiClientError } from "../../../api/client";
import { ActionButton } from "../../../components/ActionButton";
import { InlineNotice } from "../../../components/InlineNotice";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { formatError } from "../../../utils/format";
import { operationId } from "../../calendar/lib/calendarPresentation";
import {
  customSnoozeUntil,
  type AvailableCalendarReminder,
  snoozeUntil,
} from "../lib/calendarReminderActions";

type Attempt = { signature: string; operationId: string; until?: string };

export function CalendarInboxReminderActions({
  accountKey,
  reminder,
  disabled,
  onRefresh,
}: {
  accountKey: string;
  reminder: AvailableCalendarReminder;
  disabled: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempts = useRef(new Map<string, Attempt>());
  const mounted = useRef(true);
  const liveAccount = useRef(accountKey);
  liveAccount.current = accountKey;
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    attempts.current.clear();
    setBusy(false);
    setError(null);
    setCustom("");
  }, [accountKey]);
  const current = () => mounted.current && liveAccount.current === accountKey;
  const attempt = (key: string, signature: string, until?: string) => {
    const prior = attempts.current.get(key);
    if (prior?.signature === signature) return prior;
    const next = { signature, operationId: operationId(`inbox-${key}`), until };
    attempts.current.set(key, next);
    return next;
  };
  async function run(
    key: string,
    signature: string,
    action: (value: Attempt) => Promise<unknown>,
    until?: string,
  ) {
    if (busy || disabled || !current()) return;
    const value = attempt(key, signature, until);
    setBusy(true);
    setError(null);
    try {
      await action(value);
      if (!current()) return;
      attempts.current.delete(key);
      await onRefresh();
    } catch (caught) {
      if (!current()) return;
      if (caught instanceof ApiClientError && caught.status === 404) {
        setError("This reminder is no longer available.");
        await onRefresh();
      } else setError(formatError(caught));
    } finally {
      if (current()) setBusy(false);
    }
  }
  function snooze(minutes: number) {
    const existing = attempts.current.get(`snooze-${minutes}`);
    const until = existing?.until ?? snoozeUntil(minutes, reminder.expiresAt);
    if (!until) {
      setError("That snooze would be after this reminder expires.");
      return;
    }
    void run(
      `snooze-${minutes}`,
      String(minutes),
      (value) =>
        apiClient.calendarReminderSnooze(reminder.id, {
          operation_id: value.operationId,
          until: value.until!,
        }),
      until,
    );
  }
  function snoozeCustom() {
    const until = customSnoozeUntil(custom, reminder.expiresAt);
    if (!until) {
      setError("Enter a future UTC time before this reminder expires.");
      return;
    }
    void run(
      "snooze-custom",
      custom,
      (value) =>
        apiClient.calendarReminderSnooze(reminder.id, {
          operation_id: value.operationId,
          until: value.until!,
        }),
      until,
    );
  }
  return (
    <View>
      {error ? <InlineNotice tone="error" message={error} /> : null}
      <Text style={shellStyles.mutedText}>
        Available until {new Date(reminder.expiresAt).toLocaleString()}
      </Text>
      <View style={formStyles.inlineButtons}>
        {[5, 10, 30].map((minutes) => (
          <ActionButton
            compact
            key={minutes}
            disabled={
              disabled ||
              busy ||
              snoozeUntil(minutes, reminder.expiresAt) === null
            }
            label={`Snooze ${minutes} min`}
            onPress={() => snooze(minutes)}
            variant="secondary"
          />
        ))}
      </View>
      <TextInput
        accessibilityLabel="Custom snooze time"
        autoCapitalize="none"
        editable={!disabled && !busy}
        onChangeText={(value) => {
          setCustom(value);
          setError(null);
        }}
        placeholder="YYYY-MM-DDTHH:MMZ"
        placeholderTextColor={colors.textSubtle}
        style={formStyles.input}
        value={custom}
      />
      <View style={formStyles.inlineButtons}>
        <ActionButton
          compact
          disabled={disabled || busy || !custom}
          label="Snooze until custom time"
          onPress={snoozeCustom}
          variant="secondary"
        />
        <ActionButton
          compact
          disabled={disabled || busy}
          label="Dismiss reminder"
          onPress={() =>
            void run("dismiss", "dismiss", (value) =>
              apiClient.calendarReminderDismiss(reminder.id, {
                operation_id: value.operationId,
                mute_series: false,
              }),
            )
          }
          variant="secondary"
        />
        {reminder.series ? (
          <ActionButton
            compact
            disabled={disabled || busy}
            label="Mute this series"
            onPress={() =>
              void run("mute-series", "mute-series", (value) =>
                apiClient.calendarReminderDismiss(reminder.id, {
                  operation_id: value.operationId,
                  mute_series: true,
                }),
              )
            }
            variant="danger"
          />
        ) : null}
      </View>
    </View>
  );
}
