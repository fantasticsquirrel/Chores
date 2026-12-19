import { Text, View } from "react-native";

import {
  addCalendarDays,
  buildCalendarGrid,
  formatCalendarDate,
  startOfCalendarWeek,
  type CalendarWeekStart,
} from "../lib/calendarPresentation";
import {
  formatDisplayItemTime,
  householdClock,
  itemsForDate,
  rotatingWindow,
  type CalendarDisplayLayoutItem,
} from "./calendarDisplayModel";
import { displayPalette, displayStyles } from "./displayStyles";

type SharedProps = {
  anchorDate: string;
  choreCounts: { date: string; count: number }[];
  items: CalendarDisplayLayoutItem[];
  now: Date;
  palette: ReturnType<typeof displayPalette>;
  reducedMotion: boolean;
  scale: number;
  timezone: string;
};

export function WeekDisplayLayout({
  anchorDate,
  choreCounts,
  items,
  landscape,
  now,
  palette,
  reducedMotion,
  rollingWeek,
  scale,
  timeFormat,
  timezone,
  weekStart,
}: SharedProps & {
  landscape: boolean;
  rollingWeek: boolean;
  timeFormat: "12h" | "24h";
  weekStart: CalendarWeekStart;
}) {
  const start = rollingWeek
    ? anchorDate
    : startOfCalendarWeek(anchorDate, weekStart);
  const dates = Array.from({ length: 7 }, (_, index) =>
    addCalendarDays(start, index),
  );
  return (
    <View
      accessibilityLabel="Week calendar"
      style={[displayStyles.root, { backgroundColor: palette.background }]}
    >
      <Text style={[displayStyles.kicker, { color: palette.accent }]}>
        Family calendar
      </Text>
      <Text
        style={[
          displayStyles.title,
          { color: palette.text, fontSize: 48 * scale },
        ]}
      >
        The week ahead
      </Text>
      <Text style={[displayStyles.period, { color: palette.muted }]}>
        {formatCalendarDate(start, "short")} –{" "}
        {formatCalendarDate(dates[6]!, "short")}
      </Text>
      <View
        style={
          landscape ? displayStyles.weekLandscape : displayStyles.weekPortrait
        }
      >
        {dates.map((date) => {
          const plans = itemsForDate(items, date);
          const visible = rotatingWindow(
            plans,
            landscape ? 2 : 3,
            now,
            reducedMotion,
          );
          const count =
            choreCounts.find((entry) => entry.date === date)?.count ?? 0;
          const today = householdClock(now, timezone).date === date;
          return (
            <View
              key={date}
              testID={`week-day-${date}`}
              style={[
                landscape
                  ? displayStyles.weekDayLandscape
                  : displayStyles.weekDayPortrait,
                {
                  backgroundColor: today ? palette.current : palette.background,
                  borderTopColor: today ? palette.accent : palette.border,
                },
              ]}
            >
              <Text
                style={[
                  displayStyles.weekDayTitle,
                  { color: palette.text, fontSize: 21 * scale },
                ]}
              >
                {formatCalendarDate(date, "weekday").split(",")[0]}{" "}
                <Text>{Number(date.slice(8, 10))}</Text>
              </Text>
              {visible.length ? (
                visible.map((item) => {
                  const time = item.allDay
                    ? "All day"
                    : formatDisplayItemTime(item, date, timeFormat);
                  return (
                    <Text
                      accessibilityLabel={`${item.title}, ${time}`}
                      key={item.id}
                      style={[
                        displayStyles.weekItem,
                        { color: palette.text, fontSize: 13 * scale },
                      ]}
                    >
                      {time} · {item.title}
                    </Text>
                  );
                })
              ) : (
                <Text
                  style={[displayStyles.weekEmpty, { color: palette.muted }]}
                >
                  —
                </Text>
              )}
              {plans.length > visible.length ? (
                <Text
                  style={[displayStyles.monthMore, { color: palette.muted }]}
                >
                  +{plans.length - visible.length} more
                </Text>
              ) : null}
              {count ? (
                <Text
                  style={[displayStyles.choreCount, { color: palette.accent }]}
                >
                  {count} {count === 1 ? "chore" : "chores"}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

export function MonthDisplayLayout({
  anchorDate,
  choreCounts,
  items,
  now,
  palette,
  reducedMotion,
  scale,
  timezone,
  weekStart,
}: SharedProps & { weekStart: CalendarWeekStart }) {
  const grid = buildCalendarGrid(anchorDate, weekStart);
  const weekdays =
    weekStart === "MO"
      ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
      : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const today = householdClock(now, timezone).date;
  const monthTitle = new Intl.DateTimeFormat("en-US", {
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  }).format(new Date(`${anchorDate.slice(0, 7)}-01T12:00:00Z`));
  return (
    <View
      accessibilityLabel="Month calendar"
      style={[displayStyles.root, { backgroundColor: palette.background }]}
    >
      <Text style={[displayStyles.kicker, { color: palette.accent }]}>
        Family calendar
      </Text>
      <Text
        style={[
          displayStyles.title,
          { color: palette.text, fontSize: 48 * scale },
        ]}
      >
        {monthTitle}
      </Text>
      <View style={displayStyles.monthWeekdays}>
        {weekdays.map((day) => (
          <Text
            key={day}
            style={[displayStyles.monthWeekday, { color: palette.muted }]}
          >
            {day}
          </Text>
        ))}
      </View>
      <View style={displayStyles.monthGrid}>
        {grid.map((day) => {
          const plans = day.inMonth ? itemsForDate(items, day.date) : [];
          const visible = rotatingWindow(plans, 1, now, reducedMotion);
          const count = day.inMonth
            ? (choreCounts.find((entry) => entry.date === day.date)?.count ?? 0)
            : 0;
          const isToday = day.date === today;
          return (
            <View
              accessibilityLabel={`Calendar day ${day.date}${day.inMonth ? "" : ", blank outside month"}`}
              accessibilityState={{ selected: isToday }}
              key={day.date}
              style={[
                displayStyles.monthCell,
                isToday ? displayStyles.monthCellToday : null,
                {
                  backgroundColor: isToday
                    ? palette.current
                    : palette.background,
                  borderTopColor: isToday ? palette.accent : palette.border,
                },
              ]}
              testID={`month-cell-${day.date}`}
            >
              {day.inMonth ? (
                <Text
                  style={[
                    displayStyles.monthDay,
                    { color: palette.text, fontSize: 18 * scale },
                  ]}
                >
                  {day.day}
                </Text>
              ) : null}
              {visible.map((item) => (
                <Text
                  key={item.id}
                  numberOfLines={2}
                  style={[
                    displayStyles.monthItem,
                    { color: palette.text, fontSize: 10 * scale },
                  ]}
                >
                  {item.title}
                </Text>
              ))}
              {plans.length > 1 ? (
                <Text
                  style={[displayStyles.monthMore, { color: palette.muted }]}
                >
                  +{plans.length - 1} more
                </Text>
              ) : null}
              {count ? (
                <Text
                  style={[displayStyles.choreCount, { color: palette.accent }]}
                >
                  {count} {count === 1 ? "chore" : "chores"}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}
