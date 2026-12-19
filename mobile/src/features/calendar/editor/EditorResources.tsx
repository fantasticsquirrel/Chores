import { useState } from "react";
import { Alert, Text, View } from "react-native";

import type { CalendarResource } from "@family-manager/family-api/models";

import {
  ChoiceGroup,
  EditorButton,
  EditorField,
  Notice,
  ToggleChip,
} from "./EditorControls";
import type { CalendarEditorDraft } from "./editorState";
import type { EditorStyles } from "./styles";

export function EditorResources({
  busy,
  draft,
  error,
  loading,
  onChange,
  onCreate,
  onRename,
  onRetire,
  ready,
  resources,
  styles,
}: {
  busy: boolean;
  draft: CalendarEditorDraft;
  error: string | null;
  loading: boolean;
  onChange: (update: (old: CalendarEditorDraft) => CalendarEditorDraft) => void;
  onCreate: (name: string, kind: CalendarResource["kind"]) => Promise<boolean>;
  onRename: (resource: CalendarResource, name: string) => Promise<boolean>;
  onRetire: (resource: CalendarResource) => Promise<boolean>;
  ready: boolean;
  resources: CalendarResource[];
  styles: EditorStyles;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CalendarResource["kind"]>("room");
  const [rename, setRename] = useState<Record<string, string>>({});

  function toggleResource(resourceId: string) {
    onChange((old) => {
      const selected = old.resourceReservations.some(
        ({ resource_id }) => resource_id === resourceId,
      );
      return {
        ...old,
        resourceReservations: selected
          ? old.resourceReservations.filter(
              ({ resource_id }) => resource_id !== resourceId,
            )
          : [
              ...old.resourceReservations,
              {
                resource_id: resourceId,
                start: timedValue(old.start),
                end: timedValue(old.end),
                timezone: old.timezone,
              },
            ],
      };
    });
  }

  function selected(resourceId: string) {
    return (
      draft.resourceReservations.some(
        ({ resource_id }) => resource_id === resourceId,
      ) ||
      draft.transportLegs.some((leg) => leg.resource_ids.includes(resourceId))
    );
  }

  if (loading)
    return (
      <Text accessibilityLiveRegion="polite" style={styles.muted}>
        Loading shared resources…
      </Text>
    );

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionHeader}>
        Shared resources
      </Text>
      <Text style={styles.sectionHelp}>
        Book a named room, vehicle or item for this event’s current time.
      </Text>
      {error ? (
        <Notice
          styles={styles}
          title="Could not update shared resources"
          tone="error"
        >
          <Text style={styles.noticeText}>{error}</Text>
        </Notice>
      ) : null}
      {ready && resources.length === 0 ? (
        <Text style={styles.muted}>No shared resources yet.</Text>
      ) : null}
      {resources.map((resource) => {
        const nextName = rename[resource.id] ?? resource.name;
        const inUse = selected(resource.id);
        return (
          <View key={resource.id} style={styles.section}>
            <ToggleChip
              label={`${resource.name} · ${resource.kind}`}
              onPress={() => toggleResource(resource.id)}
              selected={draft.resourceReservations.some(
                ({ resource_id }) => resource_id === resource.id,
              )}
              styles={styles}
            />
            <EditorField
              label={`Rename ${resource.name}`}
              maxLength={100}
              onChange={(value) =>
                setRename((old) => ({ ...old, [resource.id]: value }))
              }
              styles={styles}
              value={nextName}
            />
            <EditorButton
              disabled={
                busy || !nextName.trim() || nextName.trim() === resource.name
              }
              label="Save resource name"
              onPress={() => void onRename(resource, nextName)}
              styles={styles}
              variant="secondary"
            />
            <EditorButton
              disabled={busy || inUse}
              label={`Retire ${resource.name}`}
              onPress={() =>
                Alert.alert(
                  `Retire ${resource.name}?`,
                  "It will no longer be offered for new bookings.",
                  [
                    { text: "Keep resource", style: "cancel" },
                    {
                      text: "Retire",
                      style: "destructive",
                      onPress: () => void onRetire(resource),
                    },
                  ],
                )
              }
              styles={styles}
              variant="danger"
            />
            {inUse ? (
              <Text style={styles.muted}>
                Remove this resource from the event before retiring it.
              </Text>
            ) : null}
          </View>
        );
      })}

      <View style={styles.divider} />
      <Text style={styles.sectionHeader}>Add resource</Text>
      <EditorField
        label="Resource name"
        maxLength={100}
        onChange={setName}
        placeholder="Study room"
        styles={styles}
        value={name}
      />
      <ChoiceGroup
        onChange={setKind}
        options={[
          { value: "vehicle", label: "Vehicle" },
          { value: "room", label: "Room" },
          { value: "equipment", label: "Equipment" },
          { value: "other", label: "Other" },
        ]}
        styles={styles}
        value={kind}
      />
      <EditorButton
        disabled={busy || !name.trim()}
        label="Add resource"
        onPress={() =>
          void onCreate(name, kind).then((created) => {
            if (created) setName("");
          })
        }
        styles={styles}
      />
    </View>
  );
}

function timedValue(value: string) {
  return value.includes("T") ? value : `${value}T00:00`;
}
