import { StyleSheet } from "react-native";

const day = {
  accent: "#b85a42",
  background: "#f5f2e9",
  border: "#b8c5b6",
  current: "#e4eddc",
  muted: "#647268",
  surface: "#fffdf7",
  text: "#19342d",
};
const night = {
  accent: "#f49b7d",
  background: "#171d25",
  border: "#53606c",
  current: "#293f3a",
  muted: "#b8c3c9",
  surface: "#202a33",
  text: "#f7f2e8",
};

export type DisplayPalette = typeof day;

export function displayPalette(
  theme: "day" | "night",
  systemDark: boolean,
): DisplayPalette {
  return theme === "night" || systemDark ? night : day;
}

export const displayStyles = StyleSheet.create({
  root: { flex: 1, minHeight: 420, padding: 18 },
  kicker: {
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 2,
    marginBottom: 10,
    textTransform: "uppercase",
  },
  title: {
    fontFamily: "serif",
    fontSize: 54,
    letterSpacing: -2,
    lineHeight: 58,
  },
  date: { fontSize: 20, marginTop: 4 },
  clock: {
    fontFamily: "serif",
    fontSize: 76,
    letterSpacing: -3,
    lineHeight: 84,
    marginVertical: 12,
  },
  todayLandscape: {
    alignItems: "stretch",
    flexDirection: "row",
    flex: 1,
    gap: 30,
  },
  todayIntro: { flex: 0.9, justifyContent: "center" },
  todayAgenda: { flex: 1.1, justifyContent: "center" },
  agendaHeading: { fontFamily: "serif", fontSize: 32, marginBottom: 10 },
  now: { fontSize: 18, fontWeight: "900", letterSpacing: 0.4, marginBottom: 5 },
  next: { fontSize: 16, fontWeight: "700", marginBottom: 14 },
  card: {
    borderLeftWidth: 4,
    borderRadius: 8,
    marginBottom: 9,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  cardTime: { fontSize: 12, fontWeight: "800" },
  cardTitle: {
    fontFamily: "serif",
    fontSize: 22,
    lineHeight: 27,
    marginTop: 2,
  },
  quiet: {
    fontFamily: "serif",
    fontSize: 22,
    fontStyle: "italic",
    marginTop: 12,
  },
  period: { fontSize: 17, marginBottom: 18 },
  weekLandscape: { flexDirection: "row", flex: 1, gap: 7 },
  weekPortrait: { flex: 1, flexDirection: "column", gap: 7 },
  weekDayLandscape: { borderTopWidth: 2, flex: 1, minHeight: 220, padding: 8 },
  weekDayPortrait: { borderTopWidth: 2, flex: 1, minHeight: 84, padding: 10 },
  weekDayTitle: { fontFamily: "serif", fontSize: 21, marginBottom: 10 },
  weekItem: {
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
    marginBottom: 8,
  },
  weekEmpty: { fontSize: 17 },
  monthWeekdays: { flexDirection: "row" },
  monthWeekday: {
    flex: 1,
    fontSize: 11,
    fontWeight: "900",
    paddingVertical: 6,
    textAlign: "center",
    textTransform: "uppercase",
  },
  monthGrid: { flex: 1, flexDirection: "row", flexWrap: "wrap" },
  monthCell: {
    borderTopWidth: 1,
    height: "16.6667%",
    minHeight: 72,
    padding: 5,
    width: "14.2857%",
  },
  monthCellToday: { borderTopWidth: 3 },
  monthDay: { fontFamily: "serif", fontSize: 18 },
  monthItem: { fontSize: 10, fontWeight: "700", marginTop: 4 },
  monthMore: { fontSize: 9, fontWeight: "800", marginTop: 3 },
  choreCount: { fontSize: 10, fontWeight: "800", marginTop: 4 },
  asleep: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  asleepTitle: { fontFamily: "serif", fontSize: 36, textAlign: "center" },
  asleepCopy: { fontSize: 16, marginTop: 10, textAlign: "center" },
});
