import { Dimensions, StyleSheet } from "react-native";

import { colors } from "../../styles/colors";
import { refreshCalendarViewStyles } from "./components/CalendarViews.styles";

function createCalendarStyles() {
  const compact = Dimensions.get("window").width < 700;
  return StyleSheet.create({
    toolbar: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderRadius: 14,
      borderWidth: 1,
      gap: 10,
      marginBottom: 14,
      padding: 12,
    },
    toolbarRow: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
    },
    eyebrow: {
      color: colors.textSubtle,
      fontSize: 11,
      fontWeight: "900",
      letterSpacing: 1.7,
      textTransform: "uppercase",
    },
    periodTitle: {
      color: colors.text,
      fontFamily: "serif",
      fontSize: compact ? 31 : 42,
      letterSpacing: -1.2,
      lineHeight: compact ? 36 : 47,
      marginTop: 2,
    },
    periodSubtitle: {
      color: colors.textMuted,
      fontSize: 13,
      lineHeight: 18,
      marginTop: 3,
    },
    chip: {
      alignItems: "center",
      backgroundColor: colors.surfaceMuted,
      borderColor: colors.borderStrong,
      borderRadius: 9,
      borderWidth: 1,
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    chipSelected: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryBorder,
    },
    chipText: {
      color: colors.textSubtle,
      fontSize: 13,
      fontWeight: "800",
    },
    chipTextSelected: {
      color: colors.text,
    },
    memberDot: {
      borderRadius: 5,
      height: 9,
      marginRight: 6,
      width: 9,
    },
    panel: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: 1,
      marginBottom: 14,
      overflow: "hidden",
    },
    panelHeader: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    panelKicker: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: "800",
      letterSpacing: 1.2,
      textTransform: "uppercase",
    },
    daySection: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      padding: 14,
    },
    daySectionToday: {
      backgroundColor: colors.primarySoft,
    },
    dayHeadingRow: {
      alignItems: "baseline",
      flexDirection: "row",
      gap: 8,
      marginBottom: 9,
    },
    dayNumber: {
      color: colors.text,
      fontFamily: "serif",
      fontSize: 29,
      letterSpacing: -1,
    },
    dayName: {
      color: colors.textMuted,
      fontSize: 13,
      fontWeight: "800",
    },
    eventCard: {
      backgroundColor: colors.surfaceMuted,
      borderColor: colors.border,
      borderLeftColor: colors.primaryBorder,
      borderLeftWidth: 4,
      borderRadius: 9,
      borderWidth: 1,
      marginBottom: 8,
      minHeight: 62,
      paddingHorizontal: 12,
      paddingVertical: 9,
    },
    eventCardConflict: {
      backgroundColor: colors.warningSurface,
      borderColor: colors.warningBorder,
    },
    eventTime: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: "800",
      letterSpacing: 0.2,
    },
    eventTitle: {
      color: colors.text,
      fontSize: 15,
      fontWeight: "800",
      lineHeight: 20,
      marginTop: 2,
    },
    eventMeta: {
      color: colors.textMuted,
      fontSize: 12,
      lineHeight: 17,
      marginTop: 2,
    },
    layerAttendance: {
      backgroundColor: colors.successSurface,
      borderLeftColor: colors.successBorder,
    },
    layerChores: {
      backgroundColor: colors.dangerSurface,
      borderLeftColor: colors.accent,
    },
    layerBirthday: {
      backgroundColor: colors.warningSurface,
      borderLeftColor: colors.warningBorder,
    },
    empty: {
      color: colors.textMuted,
      fontFamily: "serif",
      fontSize: 15,
      fontStyle: "italic",
      paddingVertical: 7,
    },
    weekStrip: {
      flexDirection: "row",
      gap: 7,
      padding: 10,
    },
    weekDay: {
      alignItems: "center",
      backgroundColor: colors.surfaceMuted,
      borderColor: colors.border,
      borderRadius: 10,
      borderWidth: 1,
      flex: 1,
      minHeight: 66,
      minWidth: 43,
      paddingHorizontal: 4,
      paddingVertical: 8,
    },
    weekDaySelected: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryBorder,
    },
    weekDayText: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: "800",
    },
    weekDayNumber: {
      color: colors.text,
      fontFamily: "serif",
      fontSize: 20,
      marginTop: 2,
    },
    weekDaySelectedText: {
      color: colors.text,
    },
    marker: {
      backgroundColor: colors.accent,
      borderRadius: 3,
      height: 5,
      marginTop: 4,
      width: 5,
    },
    monthWeekdays: {
      flexDirection: "row",
      paddingHorizontal: 7,
      paddingTop: 8,
    },
    monthWeekday: {
      color: colors.textMuted,
      flex: 1,
      fontSize: 10,
      fontWeight: "900",
      textAlign: "center",
      textTransform: "uppercase",
    },
    monthGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      padding: 6,
    },
    monthCell: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: 8,
      borderWidth: 1,
      justifyContent: "flex-start",
      margin: "0.5%",
      minHeight: compact ? 58 : 78,
      paddingHorizontal: 3,
      paddingVertical: 7,
      width: "13.28%",
    },
    monthCellOutside: { opacity: 0.42 },
    monthCellSelected: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryBorder,
    },
    monthDay: {
      color: colors.text,
      fontFamily: "serif",
      fontSize: 16,
    },
    monthCount: {
      color: colors.textMuted,
      fontSize: 9,
      fontWeight: "800",
      marginTop: 4,
      textAlign: "center",
    },
    requestCard: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      gap: 4,
      paddingVertical: 13,
    },
    sectionTitle: {
      color: colors.text,
      fontFamily: "serif",
      fontSize: 24,
      letterSpacing: -0.5,
      marginBottom: 4,
    },
    modalRoot: {
      backgroundColor: colors.background,
      flex: 1,
    },
    modalHeader: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      flexDirection: "row",
      justifyContent: "space-between",
      paddingHorizontal: 16,
      paddingVertical: 13,
    },
    modalTitle: {
      color: colors.text,
      fontFamily: "serif",
      fontSize: 24,
    },
    focusContent: {
      gap: 16,
      padding: 18,
      paddingBottom: 42,
    },
    focusClock: {
      color: colors.text,
      fontFamily: "serif",
      fontSize: compact ? 49 : 70,
      letterSpacing: -2,
    },
    focusDate: {
      color: colors.textMuted,
      fontSize: 18,
    },
    pairedCode: {
      color: colors.text,
      fontFamily: "monospace",
      fontSize: 30,
      fontWeight: "900",
      letterSpacing: 5,
      marginVertical: 12,
      textAlign: "center",
    },
    searchInput: {
      backgroundColor: colors.surface,
      borderColor: colors.borderStrong,
      borderRadius: 9,
      borderWidth: 1,
      color: colors.text,
      flexGrow: 1,
      fontSize: 16,
      minHeight: 46,
      paddingHorizontal: 12,
    },
  });
}

export let calendarStyles = createCalendarStyles();

export function refreshCalendarStyles() {
  calendarStyles = createCalendarStyles();
  refreshCalendarViewStyles();
}
