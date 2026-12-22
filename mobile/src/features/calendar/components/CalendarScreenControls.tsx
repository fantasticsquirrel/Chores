import type {
  CalendarFilter,
  CalendarViewMode,
} from "@family-manager/family-api/models/calendar";
import { Pressable, Text, TextInput, View } from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { colors } from "../../../styles/colors";
import { shellStyles } from "../../../styles/shell";
import type { CalendarEditorMode } from "../editor/CalendarEventEditor";
import {
  moveCalendarAnchor,
  type CalendarTimeFormat,
  type CalendarWeekStart,
} from "../lib/calendarPresentation";
import { calendarStyles } from "../styles";
import { CalendarPeriodHeading } from "./CalendarPeriodHeading";

export type CalendarPanel =
  | "filters"
  | "views"
  | "requests"
  | "reminders"
  | "files"
  | "displays"
  | "trash"
  | null;

export function CalendarModeControls({
  anchor,
  mode,
  onChange,
}: {
  anchor: string;
  mode: CalendarViewMode;
  onChange(mode: CalendarViewMode): void;
}) {
  return (
    <>
      <CalendarPeriodHeading anchor={anchor} mode={mode} />
      <View accessibilityRole="tablist" style={calendarStyles.toolbarRow}>
        {(["today", "week", "month", "agenda"] as const).map((value) => {
          const selected =
            mode === value || (value === "today" && mode === "day");
          return (
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              key={value}
              onPress={() => onChange(value)}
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
                {value[0]?.toUpperCase()}
                {value.slice(1)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

export function CalendarDateControls({
  anchor,
  mode,
  today,
  onChange,
}: {
  anchor: string;
  mode: CalendarViewMode;
  today: string;
  onChange(date: string, fromTodayMode: boolean, followToday: boolean): void;
}) {
  return (
    <View style={calendarStyles.toolbarRow}>
      {(
        [
          [-1, "Previous"],
          [0, "Today"],
          [1, "Next"],
        ] as const
      ).map(([direction, label]) => (
        <ActionButton
          compact
          key={label}
          label={label}
          onPress={() =>
            onChange(
              direction === 0
                ? today
                : moveCalendarAnchor(anchor, mode, direction),
              direction !== 0 && mode === "today",
              direction === 0,
            )
          }
          variant="secondary"
        />
      ))}
    </View>
  );
}

export function CalendarSearchControls({
  search,
  draft,
  setDraft,
  setSearch,
}: {
  search: string;
  draft: string;
  setDraft(value: string): void;
  setSearch(value: string): void;
}) {
  return (
    <View style={calendarStyles.toolbarRow}>
      <TextInput
        accessibilityLabel="Search calendar"
        onChangeText={setDraft}
        onSubmitEditing={() => setSearch(draft)}
        placeholder="Search authorized plans"
        placeholderTextColor={colors.textSubtle}
        returnKeyType="search"
        style={calendarStyles.searchInput}
        value={draft}
      />
      <ActionButton
        compact
        label="Search"
        onPress={() => setSearch(draft)}
        variant="secondary"
      />
      {search ? (
        <ActionButton
          compact
          label="Clear search"
          onPress={() => {
            setDraft("");
            setSearch("");
          }}
          variant="secondary"
        />
      ) : null}
    </View>
  );
}

export function CalendarActionControls({
  canWrite,
  filter,
  mode,
  panel,
  parent,
  pendingRequests,
  selectedDate,
  setEditor,
  setFocus,
  setPanel,
}: {
  canWrite: boolean;
  filter: CalendarFilter;
  mode: CalendarViewMode;
  panel: CalendarPanel;
  parent: boolean;
  pendingRequests: number;
  selectedDate: string;
  setEditor(value: CalendarEditorMode): void;
  setFocus(pending: boolean): void;
  setPanel(value: CalendarPanel): void;
}) {
  const toggle = (value: Exclude<CalendarPanel, null>) =>
    setPanel(panel === value ? null : value);
  return (
    <View style={calendarStyles.toolbarRow}>
      <ActionButton
        compact
        label="Filters"
        onPress={() => toggle("filters")}
        variant="secondary"
      />
      <ActionButton
        compact
        label="Saved views"
        onPress={() => toggle("views")}
        variant="secondary"
      />
      <ActionButton
        compact
        label={`Requests${pendingRequests ? ` (${pendingRequests})` : ""}`}
        onPress={() => toggle("requests")}
        variant="secondary"
      />
      <ActionButton
        compact
        label="Reminders"
        onPress={() => toggle("reminders")}
        variant="secondary"
      />
      {canWrite ? (
        <ActionButton
          compact
          label="Files"
          onPress={() => toggle("files")}
          variant="secondary"
        />
      ) : null}
      {parent && canWrite ? (
        <ActionButton
          compact
          label="Displays"
          onPress={() => toggle("displays")}
          variant="secondary"
        />
      ) : null}
      {parent && canWrite ? (
        <ActionButton
          compact
          label="Trash"
          onPress={() => toggle("trash")}
          variant="secondary"
        />
      ) : null}
      <ActionButton
        compact
        label="Focus"
        onPress={() => setFocus(mode !== "today" && mode !== "day")}
        variant="secondary"
      />
      {canWrite ? (
        <ActionButton
          compact
          label="Add event"
          onPress={() =>
            setEditor({
              kind: "create",
              seed: { date: selectedDate, memberIds: filter.member_ids },
            })
          }
          requiresManage
        />
      ) : null}
    </View>
  );
}

export function CalendarPreferenceControls({
  timeFormat,
  weekStart,
  setTimeFormat,
  setWeekStart,
}: {
  timeFormat: CalendarTimeFormat;
  weekStart: CalendarWeekStart;
  setTimeFormat(value: CalendarTimeFormat): void;
  setWeekStart(value: CalendarWeekStart): void;
}) {
  return (
    <View style={calendarStyles.toolbarRow}>
      <Text style={shellStyles.mutedText}>Week starts</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => setWeekStart(weekStart === "SU" ? "MO" : "SU")}
        style={calendarStyles.chip}
      >
        <Text style={calendarStyles.chipText}>
          {weekStart === "SU" ? "Sunday" : "Monday"}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => setTimeFormat(timeFormat === "12h" ? "24h" : "12h")}
        style={calendarStyles.chip}
      >
        <Text style={calendarStyles.chipText}>{timeFormat}</Text>
      </Pressable>
    </View>
  );
}
