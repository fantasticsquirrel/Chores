import { createContext, useContext, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import type { CalendarMember } from "@family-manager/family-api/models";
import { colors } from "../../../styles/colors";
import type { EditorStyles } from "./styles";

const EditorInteractionLockContext = createContext(false);

export function EditorInteractionLock({
  children,
  locked,
}: {
  children: ReactNode;
  locked: boolean;
}) {
  return (
    <EditorInteractionLockContext.Provider value={locked}>
      {children}
    </EditorInteractionLockContext.Provider>
  );
}

export function EditorButton({
  accessibilityLabel,
  disabled = false,
  label,
  onPress,
  styles,
  variant = "primary",
}: {
  accessibilityLabel?: string;
  disabled?: boolean;
  label: string;
  onPress: () => void;
  styles: EditorStyles;
  variant?: "primary" | "secondary" | "danger";
}) {
  const interactionLocked = useContext(EditorInteractionLockContext);
  disabled ||= interactionLocked;
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        variant === "secondary" ? styles.buttonSecondary : null,
        variant === "danger" ? styles.buttonDanger : null,
        disabled ? styles.buttonDisabled : null,
        pressed && !disabled ? styles.buttonPressed : null,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          variant === "secondary" ? styles.buttonTextSecondary : null,
          variant === "danger" ? styles.buttonTextDanger : null,
          disabled ? styles.buttonTextDisabled : null,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function EditorField({
  autoCapitalize,
  disabled = false,
  error,
  keyboardType,
  label,
  maxLength,
  multiline = false,
  onChange,
  placeholder,
  styles,
  value,
}: {
  autoCapitalize?: "none" | "sentences" | "words";
  disabled?: boolean;
  error?: string;
  keyboardType?: "default" | "numeric" | "url";
  label: string;
  maxLength?: number;
  multiline?: boolean;
  onChange: (value: string) => void;
  placeholder?: string;
  styles: EditorStyles;
  value: string;
}) {
  const interactionLocked = useContext(EditorInteractionLockContext);
  disabled ||= interactionLocked;
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize={autoCapitalize}
        editable={!disabled}
        keyboardType={keyboardType}
        maxLength={maxLength}
        multiline={multiline}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.textSubtle}
        style={[
          styles.input,
          multiline ? styles.multiline : null,
          error ? styles.inputError : null,
        ]}
        value={value}
      />
      {error ? (
        <Text accessibilityRole="alert" style={styles.errorText}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function ChoiceGroup<T extends string>({
  disabled = false,
  onChange,
  options,
  styles,
  value,
}: {
  disabled?: boolean;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string }>;
  styles: EditorStyles;
  value: T;
}) {
  const interactionLocked = useContext(EditorInteractionLockContext);
  disabled ||= interactionLocked;
  return (
    <View style={styles.choiceRow}>
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            key={option.value}
            onPress={() => onChange(option.value)}
            style={[
              styles.chip,
              selected ? styles.chipSelected : null,
              disabled ? styles.chipDisabled : null,
            ]}
          >
            <Text
              style={[
                styles.chipText,
                selected ? styles.chipTextSelected : null,
              ]}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ToggleChip({
  disabled = false,
  label,
  onPress,
  selected,
  styles,
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  selected: boolean;
  styles: EditorStyles;
}) {
  const interactionLocked = useContext(EditorInteractionLockContext);
  disabled ||= interactionLocked;
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.chip,
        selected ? styles.chipSelected : null,
        disabled ? styles.chipDisabled : null,
      ]}
    >
      <Text
        style={[styles.chipText, selected ? styles.chipTextSelected : null]}
      >
        {selected ? "✓ " : ""}
        {label}
      </Text>
    </Pressable>
  );
}

export function MemberPicker({
  action,
  disabled = false,
  members,
  onToggle,
  selectedIds,
  styles,
}: {
  action: string;
  disabled?: boolean;
  members: CalendarMember[];
  onToggle: (memberId: string) => void;
  selectedIds: string[];
  styles: EditorStyles;
}) {
  const interactionLocked = useContext(EditorInteractionLockContext);
  disabled ||= interactionLocked;
  return (
    <View style={styles.rowWrap}>
      {members.map((member) => {
        const selected = selectedIds.includes(member.id);
        return (
          <Pressable
            accessibilityLabel={`${member.display_name} ${action}`}
            accessibilityRole="button"
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            key={member.id}
            onPress={() => onToggle(member.id)}
            style={[
              styles.chip,
              selected ? styles.chipSelected : null,
              disabled ? styles.chipDisabled : null,
            ]}
          >
            <View style={styles.personChip}>
              <View
                style={[styles.personDot, { backgroundColor: member.accent }]}
              />
              <Text
                style={[
                  styles.chipText,
                  selected ? styles.chipTextSelected : null,
                ]}
              >
                {selected ? "✓ " : ""}
                {member.display_name}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

export function EditorSection({
  children,
  help,
  styles,
  title,
}: {
  children: ReactNode;
  help?: string;
  styles: EditorStyles;
  title: string;
}) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionHeader}>
        {title}
      </Text>
      {help ? <Text style={styles.sectionHelp}>{help}</Text> : null}
      {children}
    </View>
  );
}

export function ExpandableSection({
  children,
  expanded,
  onToggle,
  styles,
  title,
}: {
  children: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  styles: EditorStyles;
  title: string;
}) {
  const disabled = useContext(EditorInteractionLockContext);
  return (
    <View style={styles.section}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled, expanded }}
        disabled={disabled}
        onPress={onToggle}
        style={styles.expansionHeader}
      >
        <Text style={styles.sectionHeader}>{title}</Text>
        <Text style={styles.chipText}>{expanded ? "Hide" : "Show"}</Text>
      </Pressable>
      {expanded ? children : null}
    </View>
  );
}

export function Notice({
  children,
  styles,
  title,
  tone = "warning",
}: {
  children: ReactNode;
  styles: EditorStyles;
  title: string;
  tone?: "warning" | "error" | "success";
}) {
  return (
    <View
      accessibilityRole={tone === "error" ? "alert" : undefined}
      style={[
        styles.notice,
        tone === "error" ? styles.noticeError : null,
        tone === "success" ? styles.noticeSuccess : null,
      ]}
    >
      <Text style={styles.noticeTitle}>{title}</Text>
      {children}
    </View>
  );
}
