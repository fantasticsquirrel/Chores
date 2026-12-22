import { StyleSheet } from "react-native";

import { colors } from "../../../styles/colors";

function createCalendarViewStyles() {
  return StyleSheet.create({
    clockStatus: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryBorder,
      borderRadius: 9,
      borderWidth: 1,
      gap: 2,
      marginBottom: 10,
      paddingHorizontal: 11,
      paddingVertical: 8,
    },
    clockStatusText: {
      color: colors.textSubtle,
      fontSize: 13,
      fontWeight: "800",
      lineHeight: 18,
    },
    lane: {
      marginBottom: 8,
    },
    laneTitle: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: "900",
      letterSpacing: 1.1,
      marginBottom: 6,
      textTransform: "uppercase",
    },
    taskToggle: {
      alignItems: "center",
      backgroundColor: colors.surfaceMuted,
      borderColor: colors.border,
      borderRadius: 9,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 9,
    },
    taskToggleText: {
      color: colors.textSubtle,
      fontSize: 13,
      fontWeight: "800",
    },
  });
}

export let calendarViewStyles = createCalendarViewStyles();

export function refreshCalendarViewStyles() {
  calendarViewStyles = createCalendarViewStyles();
}
