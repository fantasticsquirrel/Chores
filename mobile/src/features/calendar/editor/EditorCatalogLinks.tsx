import { Text, View } from "react-native";

import type {
  CalendarEvent,
  CalendarSourceLinkKind,
} from "@family-manager/family-api/models";

import { Notice, ToggleChip } from "./EditorControls";
import type { CalendarEditorDraft } from "./editorState";
import type { EditorStyles } from "./styles";
import type {
  EditorCatalogAccess,
  EditorSourceOption,
} from "./useEditorCatalogs";

export function EditorCatalogLinks({
  access,
  draft,
  errors,
  event,
  loading,
  onChange,
  options,
  ready,
  styles,
}: {
  access: EditorCatalogAccess;
  draft: CalendarEditorDraft;
  errors: string[];
  event: CalendarEvent | null;
  loading: boolean;
  onChange: (update: (old: CalendarEditorDraft) => CalendarEditorDraft) => void;
  options: EditorSourceOption[];
  ready: boolean;
  styles: EditorStyles;
}) {
  const visible = mergeOptions(options, event, access);

  function toggle(option: EditorSourceOption) {
    onChange((old) => {
      const selected = old.sourceLinks.some(
        (link) =>
          link.kind === option.kind && link.source_id === option.sourceId,
      );
      return {
        ...old,
        sourceLinks: selected
          ? old.sourceLinks.filter(
              (link) =>
                link.kind !== option.kind || link.source_id !== option.sourceId,
            )
          : [
              ...old.sourceLinks,
              { kind: option.kind, source_id: option.sourceId },
            ],
      };
    });
  }

  if (loading)
    return (
      <Text accessibilityLiveRegion="polite" style={styles.muted}>
        Loading linked modules…
      </Text>
    );

  return (
    <>
      {ready && !access.homeschoolManage ? (
        <Text style={styles.muted}>Homeschool linking is unavailable.</Text>
      ) : null}
      {ready && !access.choresView ? (
        <Text style={styles.muted}>Chore reservations are unavailable.</Text>
      ) : null}
      {errors.map((message) => (
        <Notice key={message} styles={styles} title="Linked module unavailable">
          <Text style={styles.noticeText}>{message}</Text>
        </Notice>
      ))}
      {visible.length ? (
        <>
          <View style={styles.divider} />
          <Text style={styles.sectionHeader}>Linked items</Text>
          <Text style={styles.sectionHelp}>
            Links do not record attendance, complete chores or change the
            original item.
          </Text>
          {(
            [
              "discovery_activity",
              "recipe",
              "chore_reservation",
              "family_date",
            ] as const
          ).map((kind) => {
            const choices = visible.filter((option) => option.kind === kind);
            if (choices.length === 0) return null;
            return (
              <View key={kind}>
                <Text style={styles.label}>{kindLabel(kind)}</Text>
                <View style={styles.rowWrap}>
                  {choices.map((option) => (
                    <ToggleChip
                      key={`${option.kind}:${option.sourceId}`}
                      label={option.label}
                      onPress={() => toggle(option)}
                      selected={draft.sourceLinks.some(
                        (link) =>
                          link.kind === option.kind &&
                          link.source_id === option.sourceId,
                      )}
                      styles={styles}
                    />
                  ))}
                </View>
              </View>
            );
          })}
        </>
      ) : null}
    </>
  );
}

function mergeOptions(
  options: EditorSourceOption[],
  event: CalendarEvent | null,
  access: EditorCatalogAccess,
) {
  const values = [...options];
  for (const link of event?.source_links ?? []) {
    if (!kindAllowed(link.kind, access)) continue;
    if (
      !values.some(
        (option) =>
          option.kind === link.kind && option.sourceId === link.source_id,
      )
    ) {
      values.push({
        kind: link.kind,
        sourceId: link.source_id,
        label: link.label,
      });
    }
  }
  return values;
}

function kindAllowed(
  kind: CalendarSourceLinkKind,
  access: EditorCatalogAccess,
) {
  if (kind === "discovery_activity") return access.discoveryView;
  if (kind === "recipe") return access.recipesView;
  if (kind === "chore_reservation") return access.choresView;
  if (kind === "family_date") return access.familyTreeView;
  return false;
}

function kindLabel(kind: EditorSourceOption["kind"]) {
  if (kind === "discovery_activity") return "Discovery activity";
  if (kind === "recipe") return "Recipe";
  if (kind === "family_date") return "Family date";
  return "Chore reservation";
}
