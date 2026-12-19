import { useState } from "react";
import { Alert, Text, View } from "react-native";
import type { CalendarTemplate } from "@family-manager/family-api/models";

import {
  ChoiceGroup,
  EditorButton,
  EditorField,
  ExpandableSection,
} from "./EditorControls";
import type { CalendarEditorDraft } from "./editorState";
import { hasTemplateFields, templateWriteFromDraft } from "./personalTemplates";
import type { EditorStyles } from "./styles";
import { usePersonalTemplates } from "./usePersonalTemplates";

export function PersonalTemplates({
  draft,
  locked,
  onApply,
  styles,
}: {
  draft: CalendarEditorDraft;
  locked: boolean;
  onApply: (template: CalendarTemplate) => void;
  styles: EditorStyles;
}) {
  const [expanded, setExpanded] = useState(false);
  const catalog = usePersonalTemplates(expanded);
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const [reminders, setReminders] = useState<"defaults" | "current">(
    "defaults",
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const selected = catalog.templates.find((item) => item.id === selectedId);
  const disabled = locked || catalog.busy;

  function apply() {
    if (locked || !selected) return;
    const replace = () => onApply(selected);
    if (!hasTemplateFields(draft)) {
      replace();
      return;
    }
    Alert.alert(
      "Replace current event details?",
      "The start date, time zone, people, sharing, notes, links, and repeat stay unchanged.",
      [
        { text: "Keep editing", style: "cancel" },
        { text: "Replace fields", onPress: replace },
      ],
    );
  }

  function remove() {
    if (locked || !selected) return;
    Alert.alert("Delete saved template?", `Delete “${selected.name}”?`, [
      { text: "Keep template", style: "cancel" },
      {
        text: "Delete template",
        style: "destructive",
        onPress: () => {
          void catalog.remove(selected).then((removed) => {
            if (removed) setSelectedId("");
          });
        },
      },
    ]);
  }

  async function save() {
    if (locked) return;
    setLocalError(null);
    try {
      const saved = await catalog.create(
        templateWriteFromDraft(draft, name, reminders === "current"),
      );
      if (saved) setName("");
    } catch (caught) {
      setLocalError(
        caught instanceof Error ? caught.message : "Could not save template.",
      );
    }
  }

  return (
    <ExpandableSection
      expanded={expanded}
      onToggle={() => setExpanded((value) => !value)}
      styles={styles}
      title="Saved templates"
    >
      <Text style={styles.sectionHelp}>
        Reuse event details. The start date, people, sharing, notes, and repeats
        stay unchanged.
      </Text>
      {catalog.loading ? (
        <Text style={styles.muted}>Loading templates…</Text>
      ) : null}
      <View style={styles.rowWrap}>
        {catalog.templates.map((template) => (
          <EditorButton
            accessibilityLabel={`${template.name} template`}
            key={template.id}
            label={
              selectedId === template.id ? `✓ ${template.name}` : template.name
            }
            onPress={() => setSelectedId(template.id)}
            styles={styles}
            variant="secondary"
          />
        ))}
      </View>
      <EditorButton
        disabled={disabled || !selected}
        label="Apply template"
        onPress={apply}
        styles={styles}
      />
      <EditorButton
        disabled={disabled || !selected}
        label="Delete template"
        onPress={remove}
        styles={styles}
        variant="secondary"
      />
      <View style={styles.divider} />
      <EditorField
        disabled={disabled}
        label="Template name"
        maxLength={100}
        onChange={setName}
        styles={styles}
        value={name}
      />
      <Text style={styles.label}>Template reminders</Text>
      <ChoiceGroup
        disabled={disabled}
        onChange={setReminders}
        options={[
          { value: "defaults", label: "Keep personal defaults" },
          { value: "current", label: "Save current reminders" },
        ]}
        styles={styles}
        value={reminders}
      />
      <EditorButton
        disabled={disabled || !name.trim() || !draft.title.trim()}
        label="Save new template"
        onPress={() => void save()}
        styles={styles}
        variant="secondary"
      />
      {catalog.error || localError ? (
        <Text accessibilityRole="alert" style={styles.errorText}>
          {localError ?? catalog.error}
        </Text>
      ) : null}
    </ExpandableSection>
  );
}
