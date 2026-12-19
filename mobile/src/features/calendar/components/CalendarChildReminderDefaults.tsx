import type {
  CalendarChildReminderDefaults as ChildDefaults,
  CalendarChildReminderRuleTime,
  CalendarMember,
} from "@family-manager/family-api";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";

import { apiClient, ApiClientError } from "../../../api/client";
import { ActionButton } from "../../../components/ActionButton";
import { FieldLabel } from "../../../components/FieldLabel";
import { InlineNotice } from "../../../components/InlineNotice";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { formatError } from "../../../utils/format";
import { operationId } from "../lib/calendarPresentation";
import { calendarStyles } from "../styles";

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
}) {
  const update = (
    index: number,
    patch: Partial<CalendarChildReminderRuleTime>,
  ) =>
    onChange(
      rules.map((rule, at) => (at === index ? { ...rule, ...patch } : rule)),
    );
  const title = group === "timed" ? "Timed defaults" : "All-day defaults";
  return (
    <View>
      <FieldLabel label={title} />
      {optedOut ? (
        <Text style={shellStyles.mutedText}>
          {childName} has turned off this default.
        </Text>
      ) : null}
      {!optedOut && rules.length === 0 ? (
        <Text style={shellStyles.mutedText}>No editable default time.</Text>
      ) : null}
      {rules.map((rule, index) => {
        const label = `${childName} ${group} reminder ${index + 1}`;
        if (rule.kind === "offset") {
          return (
            <View key={rule.id ?? label} style={calendarStyles.requestCard}>
              <TextInput
                accessibilityLabel={`${label} amount`}
                editable={!disabled}
                keyboardType="number-pad"
                onChangeText={(amount) =>
                  update(index, {
                    amount: /^\d+$/.test(amount) ? Number(amount) : undefined,
                  })
                }
                placeholder="15"
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                value={rule.amount === undefined ? "" : String(rule.amount)}
              />
              <View style={formStyles.inlineButtons}>
                {(["minutes", "hours", "days", "weeks"] as const).map(
                  (unit) => (
                    <ActionButton
                      compact
                      disabled={disabled}
                      key={unit}
                      label={`${label} ${unit}`}
                      onPress={() => update(index, { unit })}
                      variant={rule.unit === unit ? "primary" : "secondary"}
                    />
                  ),
                )}
              </View>
            </View>
          );
        }
        if (rule.kind === "local_time") {
          return (
            <TextInput
              accessibilityLabel={`${label} local time`}
              autoCapitalize="none"
              editable={!disabled}
              key={rule.id ?? label}
              onChangeText={(local_time) => update(index, { local_time })}
              placeholder="HH:MM"
              placeholderTextColor={colors.textSubtle}
              style={formStyles.input}
              value={rule.local_time ?? ""}
            />
          );
        }
        return (
          <Text key={rule.id ?? label} style={shellStyles.mutedText}>
            {rule.kind === "at_start" ? "At start" : "Time to leave"} has no
            adjustable time.
          </Text>
        );
      })}
    </View>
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

export function CalendarChildReminderDefaults({
  enabled,
}: {
  enabled: boolean;
}) {
  const [children, setChildren] = useState<CalendarMember[]>([]);
  const [defaults, setDefaults] = useState<ChildDefaults | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);
  const request = useRef(0);
  const auth = useRef(apiClient.authenticationGeneration);
  const attempt = useRef<{ signature: string; operationId: string } | null>(
    null,
  );
  const current = useCallback(
    (id: number) =>
      alive.current &&
      request.current === id &&
      auth.current === apiClient.authenticationGeneration,
    [],
  );

  useEffect(() => {
    alive.current = true;
    request.current += 1;
    setChildren([]);
    setDefaults(null);
    setError(null);
    attempt.current = null;
    if (enabled) {
      const id = request.current;
      void apiClient
        .calendarMembers()
        .then((response) => {
          if (!current(id)) return;
          setChildren(
            response.members.filter(
              (member) => member.kind === "child" && member.can_schedule,
            ),
          );
        })
        .catch((caught: unknown) => {
          if (current(id))
            setError(`Could not load child defaults: ${formatError(caught)}`);
        });
    }
    const unsubscribe = apiClient.subscribeAuthentication(() => {
      request.current += 1;
      setChildren([]);
      setDefaults(null);
    });
    return () => {
      alive.current = false;
      request.current += 1;
      unsubscribe();
    };
  }, [current, enabled]);

  const load = useCallback(
    async (memberId: string, conflict = false) => {
      const id = ++request.current;
      setDefaults(null);
      setBusy(true);
      setError(null);
      setNotice(null);
      attempt.current = null;
      try {
        const response =
          await apiClient.calendarChildReminderDefaults(memberId);
        if (!current(id)) return;
        setDefaults(response.defaults);
        if (conflict)
          setNotice("Default times changed elsewhere. Latest times are shown.");
      } catch (caught) {
        if (!current(id)) return;
        setDefaults(null);
        const unavailable =
          caught instanceof ApiClientError &&
          [403, 404].includes(caught.status);
        setError(
          unavailable
            ? "Reminder defaults are unavailable for this child."
            : `Could not load child defaults: ${formatError(caught)}`,
        );
      } finally {
        if (current(id)) setBusy(false);
      }
    },
    [current],
  );

  async function save() {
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
        operationId: operationId("child-reminder-defaults"),
      };
    const id = ++request.current;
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
      if (!current(id)) return;
      attempt.current = null;
      setDefaults(response.result);
      setNotice(`${response.result.display_name}'s default times were saved.`);
    } catch (caught) {
      if (!current(id)) return;
      if (caught instanceof ApiClientError && caught.status === 409) {
        await load(defaults.member_id, true);
        return;
      }
      if (
        caught instanceof ApiClientError &&
        [403, 404].includes(caught.status)
      )
        setDefaults(null);
      setError(`Could not save child defaults: ${formatError(caught)}`);
    } finally {
      if (current(id)) setBusy(false);
    }
  }

  if (!enabled) return null;
  const valid =
    defaults !== null &&
    validRules(defaults.default_timed_rules) &&
    validRules(defaults.default_all_day_rules);
  return (
    <View style={calendarStyles.requestCard}>
      <FieldLabel label="Child default times" />
      <Text style={shellStyles.mutedText}>
        Times only. Each child keeps control of channels, opt-outs, and quiet
        hours.
      </Text>
      <View style={formStyles.inlineButtons}>
        {children.map((child) => (
          <ActionButton
            compact
            disabled={busy}
            key={child.id}
            label={`Edit ${child.display_name} defaults`}
            onPress={() => void load(child.id)}
            variant="secondary"
          />
        ))}
      </View>
      {error ? <InlineNotice tone="error" message={error} /> : null}
      {notice ? <InlineNotice tone="success" message={notice} /> : null}
      {defaults ? (
        <>
          <Text style={formStyles.rowTitle}>{defaults.display_name}</Text>
          <RuleTimes
            childName={defaults.display_name}
            disabled={busy}
            group="timed"
            optedOut={defaults.timed_opted_out}
            rules={defaults.default_timed_rules}
            onChange={(default_timed_rules) =>
              setDefaults((old) =>
                old ? { ...old, default_timed_rules } : old,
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
              setDefaults((old) =>
                old ? { ...old, default_all_day_rules } : old,
              )
            }
          />
          <ActionButton
            disabled={busy || !valid}
            label={`Save ${defaults.display_name} default times`}
            onPress={() => void save()}
          />
        </>
      ) : null}
    </View>
  );
}
