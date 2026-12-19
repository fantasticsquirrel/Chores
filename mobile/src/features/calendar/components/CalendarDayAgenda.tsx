import type {
  CalendarAttendanceBackref,
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { calendarStyles } from "../styles";
import {
  currentAndNextOccurrences,
  householdCalendarClock,
  type HouseholdCalendarClock,
} from "../lib/calendarClock";
import {
  addCalendarDays,
  calendarItemsForDate,
  type CalendarGroupedItem,
  type CalendarPresentedItem,
  type CalendarTimeFormat,
  formatCalendarClock,
  formatCalendarDate,
  formatOccurrenceTimeForDate,
} from "../lib/calendarPresentation";
import { calendarViewStyles } from "./CalendarViews.styles";

function memberNames(ids: string[], members: CalendarMember[]): string | null {
  const lookup = new Map(
    members.map((member) => [member.id, member.display_name]),
  );
  const names = ids.map((id) => lookup.get(id)).filter(Boolean);
  return names.length ? names.join(", ") : null;
}

function occurrenceSpanLabel(item: CalendarOccurrence): string | null {
  const finalDate = addCalendarDays(item.display_end_date_exclusive, -1);
  if (item.display_start_date === finalDate) return null;
  return `${formatCalendarDate(item.display_start_date, "short")}–${formatCalendarDate(finalDate, "short")}`;
}

function EventCard({
  date,
  item,
  members,
  timeFormat,
  onOpenEvent,
  onOpenAttendance,
}: {
  date: string;
  item: CalendarOccurrence;
  members: CalendarMember[];
  timeFormat: CalendarTimeFormat;
  onOpenEvent: (occurrence: CalendarOccurrence) => void;
  onOpenAttendance: (
    occurrence: CalendarOccurrence,
    backref: CalendarAttendanceBackref,
  ) => void;
}) {
  const audience = memberNames(
    [...new Set([...item.participant_member_ids, ...item.driver_member_ids])],
    members,
  );
  const timeLabel = formatOccurrenceTimeForDate(item, date, timeFormat);
  const spanLabel = occurrenceSpanLabel(item);
  const studentIds = item.school_link?.student_member_ids ?? [];
  const attendanceChoices = (
    item.school_link?.attendance_backrefs ?? []
  ).filter(
    (backref, index, rows) =>
      backref.can_view &&
      rows.findIndex(
        (candidate) =>
          candidate.child_id === backref.child_id &&
          candidate.date === backref.date,
      ) === index,
  );
  const metadata = [
    audience,
    item.school_link ? "Homeschool plan" : null,
    item.scope === "personal" ? "Personal" : null,
  ].filter((value): value is string => value !== null);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[`Open ${item.title}`, timeLabel, audience]
          .filter(Boolean)
          .join(", ")}
        onPress={() => onOpenEvent(item)}
        style={[
          calendarStyles.eventCard,
          item.has_conflict ? calendarStyles.eventCardConflict : null,
          item.color ? { borderLeftColor: item.color } : null,
        ]}
      >
        <Text style={calendarStyles.eventTime}>
          {timeLabel}
          {item.has_conflict ? " · Conflict" : ""}
        </Text>
        {spanLabel ? (
          <Text style={calendarStyles.eventMeta}>{spanLabel}</Text>
        ) : null}
        <Text numberOfLines={2} style={calendarStyles.eventTitle}>
          {item.title}
        </Text>
        {metadata.length ? (
          <Text numberOfLines={2} style={calendarStyles.eventMeta}>
            {metadata.join(" · ")}
          </Text>
        ) : null}
      </Pressable>
      {attendanceChoices.map((backref, index) => {
        const studentName = memberNames(
          studentIds[index % Math.max(studentIds.length, 1)]
            ? [studentIds[index % studentIds.length]]
            : [],
          members,
        );
        const action = backref.can_edit ? "Record" : "View";
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              attendanceChoices.length === 1
                ? `${action} attendance`
                : studentName
                  ? `${action} attendance for ${studentName} on ${backref.date}`
                  : `${action} attendance on ${backref.date}`
            }
            key={`${backref.child_id}:${backref.date}`}
            onPress={() => onOpenAttendance(item, backref)}
            style={calendarStyles.chip}
          >
            <Text style={calendarStyles.chipText}>
              {attendanceChoices.length === 1
                ? `${action} attendance`
                : `${action}${studentName ? ` ${studentName}` : ""} · ${backref.date}`}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function LayerCard({
  item,
  onOpenLayer,
}: {
  item: CalendarLayerItem;
  onOpenLayer: (item: CalendarLayerItem) => void;
}) {
  const style =
    item.layer === "attendance"
      ? calendarStyles.layerAttendance
      : item.layer === "chores"
        ? calendarStyles.layerChores
        : calendarStyles.layerBirthday;
  return (
    <Pressable
      accessibilityRole={item.href ? "button" : undefined}
      accessibilityLabel={`${item.layer}: ${item.title}`}
      disabled={!item.href}
      onPress={() => onOpenLayer(item)}
      style={[calendarStyles.eventCard, style]}
    >
      <Text style={calendarStyles.eventTime}>
        {item.layer === "attendance"
          ? "Attendance record"
          : item.layer === "chores"
            ? "Chore"
            : "Family date"}
      </Text>
      <Text style={calendarStyles.eventTitle}>{item.title}</Text>
      <Text style={calendarStyles.eventMeta}>
        {item.status}
        {item.projected ? " · Projected" : ""}
        {item.href ? " · Open" : ""}
      </Text>
    </Pressable>
  );
}

type DayAgendaProps = {
  clock?: HouseholdCalendarClock | null;
  date: string;
  grouped: Record<string, CalendarGroupedItem[]>;
  items?: CalendarPresentedItem[];
  members: CalendarMember[];
  timeFormat: CalendarTimeFormat;
  today?: string;
  onOpenEvent: (occurrence: CalendarOccurrence) => void;
  onOpenLayer: (item: CalendarLayerItem) => void;
  onOpenAttendance: (
    occurrence: CalendarOccurrence,
    backref: CalendarAttendanceBackref,
  ) => void;
};

function ItemCard({
  item,
  ...props
}: { item: CalendarPresentedItem } & DayAgendaProps) {
  return item.kind === "event" ? (
    <EventCard
      date={props.date}
      item={item.value}
      members={props.members}
      onOpenAttendance={props.onOpenAttendance}
      onOpenEvent={props.onOpenEvent}
      timeFormat={props.timeFormat}
    />
  ) : (
    <LayerCard item={item.value} onOpenLayer={props.onOpenLayer} />
  );
}

export function CalendarDayAgenda(props: DayAgendaProps) {
  const [tasksExpanded, setTasksExpanded] = useState(false);
  const items = props.items ?? calendarItemsForDate(props.grouped, props.date);
  const allDay = items.filter(
    (item) => item.kind === "event" && item.value.all_day,
  );
  const tasks = items.filter(
    (item) => item.kind === "layer" && item.value.layer === "chores",
  );
  const scheduled = items.filter(
    (item) => !allDay.includes(item) && !tasks.includes(item),
  );
  const occurrences = scheduled.flatMap((item) =>
    item.kind === "event" ? [item.value] : [],
  );
  const clock =
    props.clock ??
    (occurrences[0]
      ? householdCalendarClock(new Date(), occurrences[0].timezone)
      : null);
  const nowNext =
    clock && props.date === props.today
      ? currentAndNextOccurrences(occurrences, props.date, clock)
      : { current: [], next: [] };
  if (items.length === 0)
    return <Text style={calendarStyles.empty}>No plans</Text>;
  return (
    <View>
      {nowNext.current.length || nowNext.next.length ? (
        <View
          accessibilityLiveRegion="polite"
          style={calendarViewStyles.clockStatus}
        >
          {nowNext.current.length ? (
            <Text style={calendarViewStyles.clockStatusText}>
              Now · {nowNext.current.map(({ title }) => title).join(", ")}
            </Text>
          ) : null}
          {nowNext.next.length ? (
            <Text style={calendarViewStyles.clockStatusText}>
              Next · {nowNext.next.map(({ title }) => title).join(", ")} at{" "}
              {formatCalendarClock(
                nowNext.next[0]!.display_start,
                props.timeFormat,
              )}
            </Text>
          ) : null}
        </View>
      ) : null}
      {allDay.length ? (
        <View style={calendarViewStyles.lane}>
          <Text style={calendarViewStyles.laneTitle}>All day</Text>
          {allDay.map((item) => (
            <ItemCard
              {...props}
              item={item}
              key={`${item.key}:${props.date}`}
            />
          ))}
        </View>
      ) : null}
      {scheduled.length ? (
        <View style={calendarViewStyles.lane}>
          <Text style={calendarViewStyles.laneTitle}>Schedule</Text>
          {scheduled.map((item) => (
            <ItemCard
              {...props}
              item={item}
              key={`${item.key}:${props.date}`}
            />
          ))}
        </View>
      ) : null}
      {tasks.length ? (
        <View style={calendarViewStyles.lane}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: tasksExpanded }}
            accessibilityLabel={`${tasksExpanded ? "Hide" : "Show"} tasks (${tasks.length})`}
            onPress={() => setTasksExpanded((expanded) => !expanded)}
            style={calendarViewStyles.taskToggle}
          >
            <Text style={calendarViewStyles.taskToggleText}>Tasks</Text>
            <Text style={calendarViewStyles.taskToggleText}>
              {tasks.length} · {tasksExpanded ? "Hide" : "Show"}
            </Text>
          </Pressable>
          {tasksExpanded
            ? tasks.map((item) => (
                <ItemCard
                  {...props}
                  item={item}
                  key={`${item.key}:${props.date}`}
                />
              ))
            : null}
        </View>
      ) : null}
    </View>
  );
}

export function CalendarDaySection(props: DayAgendaProps & { today: string }) {
  const parsed = new Date(`${props.date}T12:00:00Z`);
  return (
    <View
      style={[
        calendarStyles.daySection,
        props.date === props.today ? calendarStyles.daySectionToday : null,
      ]}
    >
      <View style={calendarStyles.dayHeadingRow}>
        <Text style={calendarStyles.dayNumber}>{parsed.getUTCDate()}</Text>
        <Text style={calendarStyles.dayName}>
          {new Intl.DateTimeFormat(undefined, {
            weekday: "long",
            timeZone: "UTC",
          }).format(parsed)}
          {props.date === props.today ? " · Today" : ""}
        </Text>
      </View>
      <CalendarDayAgenda {...props} />
    </View>
  );
}
