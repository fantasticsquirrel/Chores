import type { CalendarMember } from "@family-manager/family-api";
import type { ReactElement } from "react";

import { Button } from "../../../ui";
import type { SourceCatalogOption } from "./catalogTypes";
import { draftKey, type EditorState } from "./editorState";

type Props = {
  state: EditorState;
  members: CalendarMember[];
  enabled: boolean;
  loading: boolean;
  error: string | null;
  options: SourceCatalogOption[];
  onLoad: (selectedChildMemberIds: string[]) => void;
  onChange: (patch: Partial<EditorState>) => void;
};

const KIND_LABELS: Record<SourceCatalogOption["kind"], string> = {
  discovery_activity: "Discovery",
  recipe: "Recipe",
  chore_reservation: "Chore",
};

export function SourceCatalogFields({
  state,
  members,
  enabled,
  loading,
  error,
  options,
  onLoad,
  onChange,
}: Props): ReactElement | null {
  if (!enabled && !state.sourceLinks.length) return null;
  const selectedChildren = members
    .filter(
      (member) =>
        member.kind === "child" && Boolean(state.participantRoles[member.id]),
    )
    .map((member) => member.id);
  const selected = new Set(
    state.sourceLinks.map((item) => `${item.kind}:${item.source_id}`),
  );

  return (
    <fieldset className="calendar-editor__fieldset">
      <legend>Linked items</legend>
      {enabled ? (
        <Button
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => onLoad(selectedChildren)}
        >
          {loading ? "Loading linked items…" : "Choose linked items"}
        </Button>
      ) : null}
      {error ? (
        <p className="calendar-editor__inline-error" role="alert">
          {error} Existing event edits are preserved.
        </p>
      ) : null}
      {options.length ? (
        <div className="calendar-editor__catalog-list">
          {options.map((option) => {
            const key = `${option.kind}:${option.id}`;
            return (
              <label className="calendar-editor__person-choice" key={key}>
                <input
                  type="checkbox"
                  checked={selected.has(key)}
                  onChange={(event) =>
                    onChange({
                      sourceLinks: event.target.checked
                        ? [
                            ...state.sourceLinks,
                            {
                              key: draftKey("source"),
                              kind: option.kind,
                              source_id: option.id,
                              label: option.label,
                            },
                          ]
                        : state.sourceLinks.filter(
                            (item) =>
                              item.kind !== option.kind ||
                              item.source_id !== option.id,
                          ),
                    })
                  }
                />
                {option.label} · {KIND_LABELS[option.kind]}
              </label>
            );
          })}
        </div>
      ) : null}
      {state.sourceLinks.length ? (
        <ul className="calendar-editor__compact-list">
          {state.sourceLinks
            .filter(
              (source) =>
                !options.some(
                  (option) =>
                    option.kind === source.kind &&
                    option.id === source.source_id,
                ),
            )
            .map((source) => (
              <li key={source.key}>
                <span>{source.label ?? "Linked item"}</span>
                <button
                  type="button"
                  className="calendar-editor__text-action"
                  disabled={!enabled}
                  onClick={() =>
                    onChange({
                      sourceLinks: state.sourceLinks.filter(
                        (item) => item.key !== source.key,
                      ),
                    })
                  }
                >
                  Remove
                </button>
              </li>
            ))}
        </ul>
      ) : null}
    </fieldset>
  );
}
