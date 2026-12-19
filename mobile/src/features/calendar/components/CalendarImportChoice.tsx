import { Pressable, Text } from "react-native";

import { calendarStyles } from "../styles";

export function CalendarImportChoice({
  label,
  selected,
  disabled = false,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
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
