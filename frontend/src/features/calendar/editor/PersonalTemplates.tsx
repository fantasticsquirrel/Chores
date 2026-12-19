import type { CalendarTemplate } from "@family-manager/family-api";
import { useState, type ReactElement } from "react";

import { Button, FormField, Select, TextInput } from "../../../ui";
import type { EditorState } from "./editorState";
import { hasTemplateFields, templateWriteFromState } from "./personalTemplates";
import { usePersonalTemplates } from "./usePersonalTemplates";

type Props = {
  state: EditorState;
  locked: boolean;
  onApply: (template: CalendarTemplate) => void;
};

export function PersonalTemplates({
  state,
  locked,
  onApply,
}: Props): ReactElement {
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

  async function save(): Promise<void> {
    if (locked) return;
    setLocalError(null);
    try {
      const created = await catalog.create(
        templateWriteFromState(state, name, reminders === "current"),
      );
      if (created) setName("");
    } catch (caught) {
      setLocalError(
        caught instanceof Error ? caught.message : "Could not save template.",
      );
    }
  }

  function apply(): void {
    if (locked || !selected) return;
    if (
      hasTemplateFields(state) &&
      !window.confirm(
        "Replace the current title, color, tags, duration, and reminder choice?",
      )
    )
      return;
    onApply(selected);
  }

  async function remove(): Promise<void> {
    if (
      locked ||
      !selected ||
      !window.confirm(`Delete the “${selected.name}” template?`)
    )
      return;
    if (await catalog.remove(selected)) setSelectedId("");
  }

  return (
    <details
      open={expanded}
      className="calendar-editor__details calendar-editor__templates"
    >
      <summary
        onClick={(event) => {
          event.preventDefault();
          setExpanded((value) => !value);
        }}
      >
        Saved templates
      </summary>
      <p className="calendar-editor__hint">
        Reuse event details. The start date, people, sharing, notes, and repeats
        stay unchanged.
      </p>
      {catalog.loading ? (
        <p className="calendar-editor__hint">Loading templates…</p>
      ) : null}
      <div className="calendar-editor__template-row">
        <FormField label="Saved template">
          <Select
            value={selectedId}
            disabled={disabled || catalog.loading}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            <option value="">Choose a template</option>
            {catalog.templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </Select>
        </FormField>
        <Button type="button" disabled={disabled || !selected} onClick={apply}>
          Apply template
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={disabled || !selected}
          onClick={() => void remove()}
        >
          Delete template
        </Button>
      </div>
      <div className="calendar-editor__template-row">
        <FormField label="Template name">
          <TextInput
            maxLength={100}
            value={name}
            disabled={disabled}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <FormField label="Template reminders">
          <Select
            value={reminders}
            disabled={disabled}
            onChange={(event) =>
              setReminders(event.target.value as typeof reminders)
            }
          >
            <option value="defaults">Keep personal defaults</option>
            <option value="current">Save current reminders</option>
          </Select>
        </FormField>
        <Button
          type="button"
          variant="secondary"
          disabled={disabled || !name.trim() || !state.title.trim()}
          onClick={() => void save()}
        >
          Save new template
        </Button>
      </div>
      {catalog.error || localError ? (
        <p className="calendar-editor__inline-error" role="alert">
          {localError ?? catalog.error}
        </p>
      ) : null}
    </details>
  );
}
