import type {
  CalendarFilter,
  CalendarMember,
  CalendarViewMode,
  SavedCalendarView,
} from "@family-manager/family-api/models/calendar";
import { useState } from "react";
import { Pressable, Switch, Text, TextInput, View } from "react-native";

import { apiClient } from "../../../api/client";
import type { FamilyModule } from "../../../api/models";
import { ActionButton } from "../../../components/ActionButton";
import { FieldLabel } from "../../../components/FieldLabel";
import { InlineNotice } from "../../../components/InlineNotice";
import { SectionCard } from "../../../components/SectionCard";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { formatError } from "../../../utils/format";
import {
  type CalendarTimeFormat,
  type CalendarWeekStart,
  operationId,
} from "../lib/calendarPresentation";
import { calendarStyles } from "../styles";

function ToggleRow({
  label,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={formStyles.selectableRow}>
      <Text style={formStyles.rowTitle}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        disabled={disabled}
        onValueChange={onChange}
        value={value}
      />
    </View>
  );
}

function Chip({
  label,
  selected,
  disabled = false,
  accent,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled?: boolean;
  accent?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={[
        calendarStyles.chip,
        selected ? calendarStyles.chipSelected : null,
      ]}
    >
      <View style={calendarStyles.toolbarRow}>
        {accent ? (
          <View
            style={[calendarStyles.memberDot, { backgroundColor: accent }]}
          />
        ) : null}
        <Text
          style={[
            calendarStyles.chipText,
            selected ? calendarStyles.chipTextSelected : null,
          ]}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

export function CalendarFilterPanel({
  filter,
  members,
  modules,
  onChange,
  onClose,
}: {
  filter: CalendarFilter;
  members: CalendarMember[];
  modules: FamilyModule[];
  onChange: (filter: CalendarFilter) => void;
  onClose: () => void;
}) {
  const layerOptions = [
    { key: "events" as const, label: "Events", available: true },
    {
      key: "chores" as const,
      label: "Chores",
      available: modules.some((module) => module.key === "chores"),
    },
    {
      key: "attendance" as const,
      label: "Attendance",
      available: modules.some((module) => module.key === "homeschool"),
    },
    {
      key: "birthdays" as const,
      label: "Birthdays",
      available: modules.some((module) => module.key === "family-tree"),
    },
  ];
  const patch = (change: Partial<CalendarFilter>) =>
    onChange({ ...filter, ...change });
  const toggleMember = (id: string) => {
    const selected = filter.member_ids.includes(id);
    patch({
      member_ids: selected
        ? filter.member_ids.filter((value) => value !== id)
        : [...filter.member_ids, id],
    });
  };
  return (
    <SectionCard
      title="Filters"
      subtitle="Choices within a group match any; filter groups combine together."
    >
      <FieldLabel label="People" />
      <View style={calendarStyles.toolbarRow}>
        <Chip
          label="Everyone"
          selected={filter.member_ids.length === 0}
          onPress={() => patch({ member_ids: [] })}
        />
        {members
          .filter((member) => member.can_view)
          .map((member) => (
            <Chip
              accent={member.accent}
              key={member.id}
              label={
                member.is_self
                  ? `${member.display_name} (me)`
                  : member.display_name
              }
              selected={filter.member_ids.includes(member.id)}
              onPress={() => toggleMember(member.id)}
            />
          ))}
        {filter.member_ids
          .filter((id) => !members.some((member) => member.id === id))
          .map((id) => (
            <Chip
              disabled
              key={id}
              label="Unavailable person (kept in filter)"
              selected
              onPress={() => undefined}
            />
          ))}
      </View>
      <FieldLabel label="People matching" />
      <View style={calendarStyles.toolbarRow}>
        {(["any", "together", "only"] as const).map((match) => (
          <Chip
            key={match}
            label={
              match === "any"
                ? "Any selected"
                : match === "together"
                  ? "Together"
                  : "Only these people"
            }
            selected={filter.member_match === match}
            onPress={() => patch({ member_match: match })}
          />
        ))}
      </View>
      <ToggleRow
        label="Also visible to them"
        value={filter.include_visible_to}
        onChange={(include_visible_to) => patch({ include_visible_to })}
      />
      <FieldLabel label="Layers" />
      <View style={calendarStyles.toolbarRow}>
        {layerOptions
          .filter((option) => option.available)
          .map((option) => (
            <Chip
              key={option.key}
              label={option.label}
              selected={filter.layers.includes(option.key)}
              onPress={() => {
                const layers = filter.layers.includes(option.key)
                  ? filter.layers.filter((layer) => layer !== option.key)
                  : [...filter.layers, option.key];
                patch({ layers });
              }}
            />
          ))}
      </View>
      <ToggleRow
        label="Homeschool plans only"
        value={filter.homeschool_only}
        onChange={(homeschool_only) => patch({ homeschool_only })}
      />
      <ToggleRow
        label="Conflicts only"
        value={filter.conflict === true}
        onChange={(conflict) => patch({ conflict: conflict || undefined })}
      />
      <FieldLabel label="Event scope" />
      <View style={calendarStyles.toolbarRow}>
        {(["personal", "family", "selected"] as const).map((scope) => (
          <Chip
            key={scope}
            label={scope}
            selected={filter.scopes.includes(scope)}
            onPress={() =>
              patch({
                scopes: filter.scopes.includes(scope)
                  ? filter.scopes.filter((value) => value !== scope)
                  : [...filter.scopes, scope],
              })
            }
          />
        ))}
      </View>
      <FieldLabel label="Status" />
      <View style={calendarStyles.toolbarRow}>
        {(["confirmed", "tentative", "cancelled"] as const).map((status) => (
          <Chip
            key={status}
            label={status}
            selected={filter.statuses.includes(status)}
            onPress={() =>
              patch({
                statuses: filter.statuses.includes(status)
                  ? filter.statuses.filter((value) => value !== status)
                  : [...filter.statuses, status],
              })
            }
          />
        ))}
      </View>
      <FieldLabel label="Availability" />
      <View style={calendarStyles.toolbarRow}>
        {(["busy", "free", "tentative"] as const).map((busy) => (
          <Chip
            key={busy}
            label={busy}
            selected={filter.busy_modes.includes(busy)}
            onPress={() =>
              patch({
                busy_modes: filter.busy_modes.includes(busy)
                  ? filter.busy_modes.filter((value) => value !== busy)
                  : [...filter.busy_modes, busy],
              })
            }
          />
        ))}
      </View>
      <FieldLabel label="Tags" />
      <TextInput
        accessibilityLabel="Calendar tags"
        onChangeText={(value) =>
          patch({
            tags: [
              ...new Set(
                value
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean),
              ),
            ],
          })
        }
        placeholder="school, sports"
        placeholderTextColor={colors.textSubtle}
        style={formStyles.input}
        value={filter.tags.join(", ")}
      />
      <FieldLabel label="Location contains" />
      <TextInput
        accessibilityLabel="Calendar location"
        onChangeText={(value) =>
          patch({ location_query: value.trim() || undefined })
        }
        placeholder="Library"
        placeholderTextColor={colors.textSubtle}
        style={formStyles.input}
        value={filter.location_query ?? ""}
      />
      {filter.layers.includes("chores") ? (
        <ToggleRow
          label="Show completed chores"
          value={filter.show_completed_chores}
          onChange={(show_completed_chores) => patch({ show_completed_chores })}
        />
      ) : null}
      <View style={formStyles.inlineButtons}>
        <ActionButton
          label="Clear filters"
          variant="secondary"
          onPress={() =>
            onChange({
              ...filter,
              member_ids: [],
              member_match: "any",
              include_visible_to: false,
              layers: ["events"],
              scopes: [],
              tags: [],
              statuses: [],
              busy_modes: [],
              conflict: undefined,
              location_query: undefined,
              homeschool_only: false,
              show_completed_chores: false,
            })
          }
        />
        <ActionButton label="Done" onPress={onClose} />
      </View>
    </SectionCard>
  );
}

export function SavedViewsPanel({
  canManage,
  filter,
  mode,
  timeFormat,
  timezone,
  views,
  weekStart,
  onApply,
  onClose,
  onReload,
}: {
  canManage: boolean;
  filter: CalendarFilter;
  mode: CalendarViewMode;
  timeFormat: CalendarTimeFormat;
  timezone: string;
  views: SavedCalendarView[];
  weekStart: CalendarWeekStart;
  onApply: (view: SavedCalendarView) => void;
  onClose: () => void;
  onReload: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (!canManage || !name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.calendarViewCreate({
        operation_id: operationId("view"),
        name: name.trim(),
        mode,
        timezone,
        week_start: weekStart,
        time_format: timeFormat,
        filter,
      });
      setName("");
      await onReload();
    } catch (caught) {
      setError(formatError(caught));
    } finally {
      setBusy(false);
    }
  }
  async function remove(view: SavedCalendarView) {
    if (!canManage || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.calendarViewDelete(view.id, {
        operation_id: operationId("view-delete"),
        expected_version: view.version,
      });
      await onReload();
    } catch (caught) {
      setError(formatError(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SectionCard
      title="Saved views"
      subtitle="Keep a useful set of people, layers, and view settings."
    >
      {error ? <InlineNotice tone="error" message={error} /> : null}
      {canManage ? (
        <>
          <FieldLabel label="View name" />
          <TextInput
            accessibilityLabel="View name"
            maxLength={60}
            onChangeText={setName}
            placeholder="School week"
            placeholderTextColor={colors.textSubtle}
            style={formStyles.input}
            value={name}
          />
          <ActionButton
            disabled={!name.trim() || busy}
            label="Save current view"
            onPress={() => void save()}
            requiresManage
          />
        </>
      ) : (
        <InlineNotice
          tone="info"
          message="View-only calendar. Saved views can be applied but not changed."
        />
      )}
      {views.length === 0 ? (
        <Text style={shellStyles.mutedText}>No saved views yet.</Text>
      ) : (
        views.map((view) => (
          <View key={view.id} style={calendarStyles.requestCard}>
            <Text style={formStyles.rowTitle}>{view.name}</Text>
            <Text style={formStyles.rowMeta}>
              {view.mode} · {view.time_format} · week starts{" "}
              {view.week_start === "MO" ? "Monday" : "Sunday"}
            </Text>
            <View style={formStyles.inlineButtons}>
              <ActionButton
                compact
                disabled={busy}
                label={`Apply ${view.name}`}
                onPress={() => onApply(view)}
              />
              {canManage ? (
                <ActionButton
                  compact
                  disabled={busy}
                  label={`Delete ${view.name}`}
                  variant="danger"
                  onPress={() => void remove(view)}
                  requiresManage
                />
              ) : null}
            </View>
          </View>
        ))
      )}
      <ActionButton label="Done" variant="secondary" onPress={onClose} />
    </SectionCard>
  );
}

export { CalendarRequestsPanel } from "./CalendarRequestsPanel";

export { CalendarReminderPanel } from "./CalendarReminderPanel";

export { CalendarPortabilityPanel } from "./CalendarPortabilityPanel";

export { CalendarDisplayManagementPanel } from "./CalendarDisplayManagementPanel";
