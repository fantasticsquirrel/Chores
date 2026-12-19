import type { CalendarViewMode } from "@family-manager/family-api/models/calendar";
import { Text, View } from "react-native";

import { formatCalendarDate } from "../lib/calendarPresentation";
import { calendarStyles } from "../styles";

export function CalendarPeriodHeading({
  anchor,
  mode,
}: {
  anchor: string;
  mode: CalendarViewMode;
}) {
  const parsed = new Date(`${anchor}T12:00:00Z`);
  const title =
    mode === "today"
      ? "Today"
      : mode === "day"
        ? formatCalendarDate(anchor, "weekday")
        : mode === "week"
          ? "This week"
          : mode === "month"
            ? new Intl.DateTimeFormat(undefined, {
                month: "long",
                year: "numeric",
                timeZone: "UTC",
              }).format(parsed)
            : "Agenda";
  return (
    <View>
      <Text style={calendarStyles.eyebrow}>Calendar</Text>
      <Text style={calendarStyles.periodTitle}>{title}</Text>
      <Text style={calendarStyles.periodSubtitle}>
        {formatCalendarDate(anchor, "long")}
      </Text>
    </View>
  );
}
