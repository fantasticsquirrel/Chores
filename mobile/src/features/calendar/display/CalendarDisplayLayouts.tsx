import { Text, useColorScheme, useWindowDimensions, View } from "react-native";

import {
  formatCalendarDate,
  type CalendarWeekStart,
} from "../lib/calendarPresentation";
import {
  formatDisplayClock,
  formatDisplayItemTime,
  householdClock,
  isCurrentItem,
  isFinishedItem,
  itemsForDate,
  rotatingWindow,
  type CalendarDisplayLayoutItem,
} from "./calendarDisplayModel";
import {
  MonthDisplayLayout,
  WeekDisplayLayout,
} from "./CalendarDisplayPeriodLayouts";
import {
  displayPalette,
  displayStyles,
  type DisplayPalette,
} from "./displayStyles";

export type { CalendarDisplayLayoutItem } from "./calendarDisplayModel";

type Props = {
  anchorDate: string;
  choreCounts: { date: string; count: number }[];
  fontScale: "normal" | "large" | "extra_large";
  items: CalendarDisplayLayoutItem[];
  now: Date;
  orientation: "auto" | "landscape" | "portrait";
  preset: "today" | "week" | "month";
  paletteOverride?: DisplayPalette;
  reducedMotion: boolean;
  rollingWeek?: boolean;
  theme: "day" | "night" | "auto";
  timezone: string;
  timeFormat?: "12h" | "24h";
  weekStart?: CalendarWeekStart;
};

function itemCard(
  item: CalendarDisplayLayoutItem,
  date: string,
  palette: ReturnType<typeof displayPalette>,
  scale: number,
  timeFormat: "12h" | "24h",
) {
  return (
    <View
      key={item.id}
      style={[
        displayStyles.card,
        {
          backgroundColor: palette.surface,
          borderLeftColor: item.accents[0] ?? palette.accent,
        },
      ]}
    >
      <Text
        style={[
          displayStyles.cardTime,
          { color: palette.muted, fontSize: 12 * scale },
        ]}
      >
        {formatDisplayItemTime(item, date, timeFormat)}
      </Text>
      <Text
        style={[
          displayStyles.cardTitle,
          { color: palette.text, fontSize: 22 * scale },
        ]}
      >
        {item.title}
      </Text>
    </View>
  );
}

function TodayLayout({
  anchorDate,
  choreCounts,
  items,
  now,
  palette,
  scale,
  timeFormat,
  timezone,
  landscape,
  reducedMotion,
}: {
  anchorDate: string;
  choreCounts: Props["choreCounts"];
  items: CalendarDisplayLayoutItem[];
  now: Date;
  palette: ReturnType<typeof displayPalette>;
  scale: number;
  timeFormat: "12h" | "24h";
  timezone: string;
  landscape: boolean;
  reducedMotion: boolean;
}) {
  const clock = householdClock(now, timezone);
  const plans = itemsForDate(items, anchorDate);
  const activePlans =
    clock.date === anchorDate
      ? plans.filter((item) => !isFinishedItem(item, clock))
      : plans;
  const current =
    activePlans.find((item) => isCurrentItem(item, clock)) ??
    activePlans.find((item) => item.allDay);
  const next = activePlans.find(
    (item) => !item.allDay && item.start > clock.dateTime,
  );
  const visible = rotatingWindow(activePlans, 4, now, reducedMotion);
  const chores =
    choreCounts.find((entry) => entry.date === anchorDate)?.count ?? 0;
  return (
    <View
      accessibilityLabel="Today calendar"
      style={[displayStyles.root, { backgroundColor: palette.background }]}
    >
      <Text style={[displayStyles.kicker, { color: palette.accent }]}>
        Family calendar
      </Text>
      <View style={landscape ? displayStyles.todayLandscape : undefined}>
        <View style={displayStyles.todayIntro}>
          <Text
            style={[
              displayStyles.title,
              { color: palette.text, fontSize: 54 * scale },
            ]}
          >
            {formatCalendarDate(anchorDate, "weekday").split(",")[0]}
          </Text>
          <Text
            style={[
              displayStyles.date,
              { color: palette.muted, fontSize: 20 * scale },
            ]}
          >
            {formatCalendarDate(anchorDate, "long")}
          </Text>
          <Text
            style={[
              displayStyles.clock,
              { color: palette.text, fontSize: 76 * scale },
            ]}
          >
            {formatDisplayClock(clock.time, timeFormat)}
          </Text>
        </View>
        <View style={displayStyles.todayAgenda}>
          <Text
            style={[
              displayStyles.agendaHeading,
              { color: palette.text, fontSize: 32 * scale },
            ]}
          >
            Today together
          </Text>
          <Text
            style={[
              displayStyles.now,
              { color: palette.text, fontSize: 18 * scale },
            ]}
          >
            {current ? `Now · ${current.title}` : "Now · Free time"}
          </Text>
          {next ? (
            <Text
              style={[
                displayStyles.next,
                { color: palette.muted, fontSize: 16 * scale },
              ]}
            >
              Next · {formatDisplayItemTime(next, anchorDate, timeFormat)} ·{" "}
              {next.title}
            </Text>
          ) : null}
          {activePlans.length === 0 ? (
            <Text style={[displayStyles.quiet, { color: palette.muted }]}>
              A quiet day together.
            </Text>
          ) : (
            visible.map((item) =>
              itemCard(item, anchorDate, palette, scale, timeFormat),
            )
          )}
          {activePlans.length > visible.length ? (
            <Text style={[displayStyles.next, { color: palette.muted }]}>
              +{activePlans.length - visible.length} more
            </Text>
          ) : null}
          {chores ? (
            <Text
              style={[
                displayStyles.next,
                { color: palette.accent, fontWeight: "900" },
              ]}
            >
              {chores} {chores === 1 ? "chore" : "chores"} today
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function CalendarDisplayLayouts(props: Props) {
  const dimensions = useWindowDimensions();
  const systemDark = useColorScheme() === "dark";
  const palette =
    props.paletteOverride ??
    displayPalette(
      props.theme === "auto" ? "day" : props.theme,
      props.theme === "auto" && systemDark,
    );
  const landscape =
    props.orientation === "landscape" ||
    (props.orientation === "auto" && dimensions.width >= dimensions.height);
  const scale =
    props.fontScale === "extra_large"
      ? 1.22
      : props.fontScale === "large"
        ? 1.1
        : 1;
  const timeFormat = props.timeFormat ?? "24h";
  const weekStart = props.weekStart ?? "MO";
  if (props.preset === "today")
    return (
      <TodayLayout
        {...props}
        landscape={landscape}
        palette={palette}
        scale={scale}
        timeFormat={timeFormat}
      />
    );
  if (props.preset === "week")
    return (
      <WeekDisplayLayout
        {...props}
        landscape={landscape}
        palette={palette}
        rollingWeek={props.rollingWeek ?? false}
        scale={scale}
        timeFormat={timeFormat}
        weekStart={weekStart}
      />
    );
  return (
    <MonthDisplayLayout
      {...props}
      palette={palette}
      scale={scale}
      weekStart={weekStart}
    />
  );
}
