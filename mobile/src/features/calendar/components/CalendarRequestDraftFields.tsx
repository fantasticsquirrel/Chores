import type { CalendarMember } from "@family-manager/family-api/models/calendar";
import { Pressable, Switch, Text, TextInput, View } from "react-native";

import { FieldLabel } from "../../../components/FieldLabel";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import type { RequestDraft } from "../lib/calendarRequestPanel";
import { calendarStyles } from "../styles";

function Chip({
  label,
  selected,
  accent,
  onPress,
}: {
  label: string;
  selected: boolean;
  accent?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[
        calendarStyles.chip,
        selected ? calendarStyles.chipSelected : null,
      ]}
    >
      <View style={calendarStyles.toolbarRow}>
        {accent ? (
          <View
            style={[calendarStyles.memberDot, { backgroundColor: accent }]}
          />
        ) : null}
        <Text
          style={[
            calendarStyles.chipText,
            selected ? calendarStyles.chipTextSelected : null,
          ]}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

export function CalendarRequestDraftFields({
  draft,
  members,
  onChange,
}: {
  draft: RequestDraft;
  members: CalendarMember[];
  onChange: (draft: RequestDraft) => void;
}) {
  const patch = (change: Partial<RequestDraft>) =>
    onChange({ ...draft, ...change });
  return (
    <>
      <FieldLabel label="Title" />
      <TextInput
        accessibilityLabel="Request title"
        maxLength={80}
        onChangeText={(title) => patch({ title })}
        placeholder="Library club"
        placeholderTextColor={colors.textSubtle}
        style={formStyles.input}
        value={draft.title}
      />
      <FieldLabel label="Date" />
      <TextInput
        accessibilityLabel="Request date"
        onChangeText={(date) => patch({ date })}
        placeholder="YYYY-MM-DD"
        placeholderTextColor={colors.textSubtle}
        style={formStyles.input}
        value={draft.date}
      />
      <View style={calendarStyles.toolbarRow}>
        <View style={{ flex: 1 }}>
          <FieldLabel label="Starts" />
          <TextInput
            accessibilityLabel="Request starts"
            onChangeText={(start) => patch({ start })}
            placeholder="HH:MM"
            placeholderTextColor={colors.textSubtle}
            style={formStyles.input}
            value={draft.start}
          />
        </View>
        <View style={{ flex: 1 }}>
          <FieldLabel label="Ends" />
          <TextInput
            accessibilityLabel="Request ends"
            onChangeText={(end) => patch({ end })}
            placeholder="HH:MM"
            placeholderTextColor={colors.textSubtle}
            style={formStyles.input}
            value={draft.end}
          />
        </View>
      </View>
      <View style={calendarStyles.toolbarRow}>
        {(["family", "selected"] as const).map((audience) => (
          <Chip
            key={audience}
            label={audience === "family" ? "Everyone" : "Selected people"}
            selected={draft.audience === audience}
            onPress={() => patch({ audience })}
          />
        ))}
      </View>
      {draft.audience === "selected" ? (
        <View style={calendarStyles.toolbarRow}>
          {members
            .filter((member) => !member.is_self && member.can_view)
            .map((member) => (
              <Chip
                accent={member.accent}
                key={member.id}
                label={`Suggest ${member.display_name}`}
                selected={draft.suggested.includes(member.id)}
                onPress={() =>
                  patch({
                    suggested: draft.suggested.includes(member.id)
                      ? draft.suggested.filter((id) => id !== member.id)
                      : [...draft.suggested, member.id],
                  })
                }
              />
            ))}
        </View>
      ) : null}
      <View style={formStyles.selectableRow}>
        <Text style={formStyles.rowTitle}>I need a ride</Text>
        <Switch
          accessibilityLabel="I need a ride"
          onValueChange={(needsRide) => patch({ needsRide })}
          value={draft.needsRide}
        />
      </View>
      <FieldLabel label="Note for parents" />
      <TextInput
        accessibilityLabel="Request note"
        maxLength={500}
        multiline
        onChangeText={(note) => patch({ note })}
        placeholder="Optional private note"
        placeholderTextColor={colors.textSubtle}
        style={[formStyles.input, formStyles.multilineInput]}
        value={draft.note}
      />
    </>
  );
}
