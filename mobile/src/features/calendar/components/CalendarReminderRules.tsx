import type {
  CalendarReminderChannel,
  CalendarReminderRule,
} from "@family-manager/family-api/models/calendar";
import { Pressable, Text, TextInput, View } from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { FieldLabel } from "../../../components/FieldLabel";
import { formStyles } from "../../../styles/forms";
import { colors } from "../../../styles/colors";
import { calendarStyles } from "../styles";

const KINDS = [
  "none",
  "offset",
  "time_to_leave",
  "at_start",
  "local_time",
] as const;
const CHANNELS: CalendarReminderChannel[] = [
  "in_app",
  "browser_push",
  "native_push",
];

function Choice({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={[
        calendarStyles.chip,
        selected ? calendarStyles.chipSelected : null,
      ]}
    >
      <Text
        style={[
          calendarStyles.chipText,
          selected ? calendarStyles.chipTextSelected : null,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function normalizedRule(
  rule: CalendarReminderRule,
  kind: CalendarReminderRule["kind"],
): CalendarReminderRule {
  if (kind === "offset")
    return {
      id: rule.id,
      kind,
      amount: 15,
      unit: "minutes",
      channels: rule.channels,
    };
  if (kind === "local_time")
    return { id: rule.id, kind, local_time: "18:00", channels: rule.channels };
  return { id: rule.id, kind, channels: rule.channels };
}

export function CalendarReminderRuleList({
  label,
  rules,
  disabled,
  onChange,
}: {
  label: string;
  rules: CalendarReminderRule[];
  disabled: boolean;
  onChange: (rules: CalendarReminderRule[]) => void;
}) {
  const update = (index: number, rule: CalendarReminderRule) =>
    onChange(rules.map((old, at) => (at === index ? rule : old)));
  return (
    <View>
      <FieldLabel label={label} />
      {rules.map((rule, index) => (
        <View
          key={rule.id ?? `${label}:${index}`}
          style={calendarStyles.requestCard}
        >
          <View style={calendarStyles.toolbarRow}>
            {KINDS.map((kind) => (
              <Choice
                key={kind}
                disabled={disabled}
                label={
                  kind === "none"
                    ? "None"
                    : kind === "offset"
                      ? "Before"
                      : kind === "time_to_leave"
                        ? "Time to leave"
                        : kind === "at_start"
                          ? "At start"
                          : "Local clock"
                }
                selected={rule.kind === kind}
                onPress={() => update(index, normalizedRule(rule, kind))}
              />
            ))}
          </View>
          {rule.kind === "offset" ? (
            <>
              <TextInput
                accessibilityLabel={`${label} rule ${index + 1} amount`}
                editable={!disabled}
                keyboardType="number-pad"
                onChangeText={(amount) =>
                  update(index, {
                    ...rule,
                    amount: /^\d+$/.test(amount) ? Number(amount) : undefined,
                  })
                }
                placeholder="15"
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                value={rule.amount === undefined ? "" : String(rule.amount)}
              />
              <View style={calendarStyles.toolbarRow}>
                {(["minutes", "hours", "days", "weeks"] as const).map(
                  (unit) => (
                    <Choice
                      key={unit}
                      disabled={disabled}
                      label={unit}
                      selected={rule.unit === unit}
                      onPress={() => update(index, { ...rule, unit })}
                    />
                  ),
                )}
              </View>
            </>
          ) : null}
          {rule.kind === "local_time" ? (
            <TextInput
              accessibilityLabel={`${label} rule ${index + 1} local time`}
              autoCapitalize="none"
              editable={!disabled}
              onChangeText={(local_time) =>
                update(index, { ...rule, local_time })
              }
              placeholder="HH:MM"
              placeholderTextColor={colors.textSubtle}
              style={formStyles.input}
              value={rule.local_time ?? ""}
            />
          ) : null}
          <View style={calendarStyles.toolbarRow}>
            {CHANNELS.map((channel) => (
              <Choice
                key={channel}
                disabled={
                  disabled ||
                  (rule.channels.length === 1 && rule.channels[0] === channel)
                }
                label={channel.replaceAll("_", " ")}
                selected={rule.channels.includes(channel)}
                onPress={() =>
                  update(index, {
                    ...rule,
                    channels: rule.channels.includes(channel)
                      ? rule.channels.filter((value) => value !== channel)
                      : [...rule.channels, channel],
                  })
                }
              />
            ))}
          </View>
          <ActionButton
            compact
            disabled={disabled}
            label={`Remove ${label} rule ${index + 1}`}
            onPress={() => onChange(rules.filter((_, at) => at !== index))}
            variant="danger"
          />
        </View>
      ))}
      <ActionButton
        disabled={disabled || rules.length >= 5}
        label={`Add ${label} rule`}
        onPress={() =>
          onChange([
            ...rules,
            {
              kind: "offset",
              amount: 15,
              unit: "minutes",
              channels: ["in_app"],
            },
          ])
        }
        variant="secondary"
      />
    </View>
  );
}
