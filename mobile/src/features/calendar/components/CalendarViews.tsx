import type {
  CalendarAttendanceBackref,
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
  CalendarViewMode,
} from "@family-manager/family-api/models/calendar";
import { Pressable, Text, View } from "react-native";

import { shellStyles } from "../../../styles/shell";
import {
  addCalendarDays,
  buildCalendarGrid,
  calendarAgendaItems,
  calendarItemsForDate,
  calendarRangeForView,
  type CalendarGroupedItem,
  type CalendarTimeFormat,
  type CalendarWeekStart,
  formatCalendarDate,
  startOfCalendarWeek,
} from "../lib/calendarPresentation";
import { calendarStyles } from "../styles";
import type { HouseholdCalendarClock } from "../lib/calendarClock";
import { CalendarDaySection } from "./CalendarDayAgenda";

export function CalendarViews({
  anchor,
  clock,
  grouped,
  members,
  mode,
  selectedDate,
  timeFormat,
  today,
  weekStart,
  onOpenAttendance,
  onOpenEvent,
  onOpenLayer,
  onSelectDate,
}: {
  anchor: string;
  clock?: HouseholdCalendarClock | null;
  grouped: Record<string, CalendarGroupedItem[]>;
  members: CalendarMember[];
  mode: CalendarViewMode;
  selectedDate: string;
  timeFormat: CalendarTimeFormat;
  today: string;
  weekStart: CalendarWeekStart;
  onOpenAttendance: (
    occurrence: CalendarOccurrence,
    backref: CalendarAttendanceBackref,
  ) => void;
  onOpenEvent: (occurrence: CalendarOccurrence) => void;
  onOpenLayer: (item: CalendarLayerItem) => void;
  onSelectDate: (date: string) => void;
}) {
  const shared = {
    clock,
    grouped,
    members,
    timeFormat,
    onOpenAttendance,
    onOpenEvent,
    onOpenLayer,
  };
  if (mode === "today" || mode === "day") {
    return (
      <View style={calendarStyles.panel}>
        <CalendarDaySection date={anchor} today={today} {...shared} />
      </View>
    );
  }
  if (mode === "week") {
    const start = startOfCalendarWeek(anchor, weekStart);
    const days = Array.from({ length: 7 }, (_, index) =>
      addCalendarDays(start, index),
    );
    return (
      <View style={calendarStyles.panel}>
        <View accessibilityRole="tablist" style={calendarStyles.weekStrip}>
          {days.map((date) => {
            const selected = date === selectedDate;
            const parsed = new Date(`${date}T12:00:00Z`);
            return (
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                key={date}
                onPress={() => onSelectDate(date)}
                style={[
                  calendarStyles.weekDay,
                  selected ? calendarStyles.weekDaySelected : null,
                ]}
              >
                <Text
                  style={[
                    calendarStyles.weekDayText,
                    selected ? calendarStyles.weekDaySelectedText : null,
                  ]}
                >
                  {new Intl.DateTimeFormat(undefined, {
                    weekday: "narrow",
                    timeZone: "UTC",
                  }).format(parsed)}
                </Text>
                <Text
                  style={[
                    calendarStyles.weekDayNumber,
                    selected ? calendarStyles.weekDaySelectedText : null,
                  ]}
                >
                  {parsed.getUTCDate()}
                </Text>
                {calendarItemsForDate(grouped, date).length > 0 ? (
                  <View style={calendarStyles.marker} />
                ) : null}
              </Pressable>
            );
          })}
        </View>
        <CalendarDaySection date={selectedDate} today={today} {...shared} />
      </View>
    );
  }
  if (mode === "month") {
    const grid = buildCalendarGrid(anchor, weekStart);
    const labels =
      weekStart === "SU"
        ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
        : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    return (
      <View style={calendarStyles.panel}>
        <View style={calendarStyles.monthWeekdays}>
          {labels.map((label) => (
            <Text key={label} style={calendarStyles.monthWeekday}>
              {label}
            </Text>
          ))}
        </View>
        <View style={calendarStyles.monthGrid}>
          {grid.map((day) => {
            const selected = day.date === selectedDate;
            const count = calendarItemsForDate(grouped, day.date).length;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${formatCalendarDate(day.date, "weekday")}, ${count} items`}
                key={day.date}
                onPress={() => onSelectDate(day.date)}
                style={[
                  calendarStyles.monthCell,
                  !day.inMonth ? calendarStyles.monthCellOutside : null,
                  selected ? calendarStyles.monthCellSelected : null,
                ]}
              >
                <Text style={calendarStyles.monthDay}>{day.day}</Text>
                {count ? (
                  <Text numberOfLines={2} style={calendarStyles.monthCount}>
                    {count} {count === 1 ? "item" : "items"}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        <CalendarDaySection date={selectedDate} today={today} {...shared} />
      </View>
    );
  }
  const agenda = calendarAgendaItems(
    grouped,
    calendarRangeForView("agenda", anchor, weekStart),
  );
  const dates = Object.keys(agenda).sort();
  return (
    <View style={calendarStyles.panel}>
      {dates.length === 0 ? (
        <Text style={[calendarStyles.empty, { padding: 18 }]}>
          No plans in this range.
        </Text>
      ) : null}
      {dates.map((date) => (
        <CalendarDaySection
          date={date}
          items={agenda[date]}
          key={date}
          today={today}
          {...shared}
        />
      ))}
      {dates.length > 0 ? (
        <Text style={[shellStyles.mutedText, { padding: 14 }]}>
          Showing authorized results once, even when several people match.
        </Text>
      ) : null}
    </View>
  );
}
