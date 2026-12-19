import { useKeepAwake } from "expo-keep-awake";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { householdClock } from "./calendarDisplayModel";

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    backgroundColor: "#10251f",
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  clock: { color: "#f7f1e7", fontFamily: "serif", fontSize: 76 },
  date: { color: "#f7f1e7", fontSize: 24, marginTop: 12 },
  status: { color: "#b6c4b8", fontSize: 16, fontWeight: "800", marginTop: 18 },
});

export function CalendarDisplayBoundaryView({
  timezone,
}: {
  timezone: string;
}) {
  useKeepAwake("paired-calendar-display");
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 1_000);
    return () => clearInterval(interval);
  }, []);
  const clock = householdClock(now, timezone);
  const date = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "long",
    timeZone: timezone,
    weekday: "long",
  }).format(now);
  return (
    <View accessibilityLabel="Calendar updating" style={styles.root}>
      <Text style={styles.clock}>{clock.time}</Text>
      <Text style={styles.date}>{date}</Text>
      <Text accessibilityRole="progressbar" style={styles.status}>
        Updating calendar…
      </Text>
    </View>
  );
}
