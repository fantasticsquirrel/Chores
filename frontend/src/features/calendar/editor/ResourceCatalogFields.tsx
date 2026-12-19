import type { CalendarResource } from "@family-manager/family-api";
import { useState, type ReactElement } from "react";

import { Button, FormField, Select, TextInput } from "../../../ui";
import { draftKey, type EditorState } from "./editorState";

type Props = {
  state: EditorState;
  resources: CalendarResource[];
  loading: boolean;
  error: string | null;
  canManage: boolean;
  onLoad: () => void;
  onChange: (patch: Partial<EditorState>) => void;
  onCreate: (name: string, kind: CalendarResource["kind"]) => Promise<void>;
  onRename: (resource: CalendarResource, name: string) => Promise<void>;
  onRetire: (resource: CalendarResource) => Promise<void>;
};

function localRange(state: EditorState): { start: string; end: string } {
  return {
    start: state.allDay
      ? `${state.startDate}T00:00`
      : `${state.startDate}T${state.startTime}`,
    end: state.allDay
      ? `${state.endDate}T00:00`
      : `${state.endDate}T${state.endTime}`,
  };
}

export function ResourceCatalogFields({
  state,
  resources,
  loading,
  error,
  canManage,
  onLoad,
  onChange,
  onCreate,
  onRename,
  onRetire,
}: Props): ReactElement | null {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CalendarResource["kind"]>("vehicle");
  const [actionError, setActionError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [renaming, setRenaming] = useState<CalendarResource | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [retiring, setRetiring] = useState<CalendarResource | null>(null);

  if (!canManage) return null;
  const selectedIds = new Set(
    state.resourceReservations.map((reservation) => reservation.resource_id),
  );
  const range = localRange(state);

  async function run(action: () => Promise<void>): Promise<void> {
    setWorking(true);
    setActionError(null);
    try {
      await action();
    } catch (caught: unknown) {
      setActionError(
        caught instanceof Error
          ? caught.message
          : "Could not update the resource.",
      );
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="calendar-editor__resource-summary">
      <div className="calendar-editor__section-heading">
        <div>
          <h3>Shared resources</h3>
          <p>Reserve a named room, vehicle, or item for the event time.</p>
        </div>
        <Button
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={onLoad}
        >
          {loading ? "Loading resources…" : "Choose resources"}
        </Button>
      </div>
      {error ? (
        <p className="calendar-editor__inline-error" role="alert">
          Resources could not be loaded. Your event edits are preserved.
        </p>
      ) : null}
      {resources.length ? (
        <div className="calendar-editor__catalog-list">
          {resources.map((resource) => (
            <label className="calendar-editor__person-choice" key={resource.id}>
              <input
                type="checkbox"
                checked={selectedIds.has(resource.id)}
                onChange={(event) =>
                  onChange({
                    resourceReservations: event.target.checked
                      ? [
                          ...state.resourceReservations,
                          {
                            key: draftKey("resource"),
                            resource_id: resource.id,
                            start: range.start,
                            end: range.end,
                            timezone: state.timezone,
                          },
                        ]
                      : state.resourceReservations.filter(
                          (item) => item.resource_id !== resource.id,
                        ),
                  })
                }
              />
              {resource.name} · {resource.kind}
            </label>
          ))}
        </div>
      ) : !loading ? (
        <p className="calendar-editor__hint">
          No active resources yet. Add one below when a shared item should be
          booked.
        </p>
      ) : null}

      <details className="calendar-editor__nested-details">
        <summary>Manage shared resources</summary>
        <div className="calendar-editor__grid calendar-editor__grid--three">
          <FormField label="Resource name">
            <TextInput
              value={name}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
            />
          </FormField>
          <FormField label="Resource type">
            <Select
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as CalendarResource["kind"])
              }
            >
              <option value="vehicle">Vehicle</option>
              <option value="room">Room</option>
              <option value="equipment">Equipment</option>
              <option value="other">Other</option>
            </Select>
          </FormField>
          <Button
            type="button"
            disabled={working || !name.trim()}
            onClick={() =>
              void run(async () => {
                await onCreate(name, kind);
                setName("");
              })
            }
          >
            Add resource
          </Button>
        </div>
        {resources.length ? (
          <ul className="calendar-editor__compact-list">
            {resources.map((resource) => (
              <li key={resource.id}>
                {renaming?.id === resource.id ? (
                  <>
                    <TextInput
                      aria-label={`New name for ${resource.name}`}
                      value={renameValue}
                      maxLength={120}
                      onChange={(event) => setRenameValue(event.target.value)}
                    />
                    <Button
                      type="button"
                      disabled={working || !renameValue.trim()}
                      onClick={() =>
                        void run(async () => {
                          await onRename(resource, renameValue);
                          setRenaming(null);
                        })
                      }
                    >
                      Save name
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setRenaming(null)}
                    >
                      Cancel
                    </Button>
                  </>
                ) : retiring?.id === resource.id ? (
                  <>
                    <span>
                      Retire {resource.name}? Existing events keep their
                      history.
                    </span>
                    <Button
                      type="button"
                      variant="danger"
                      disabled={working}
                      onClick={() =>
                        void run(async () => {
                          await onRetire(resource);
                          setRetiring(null);
                        })
                      }
                    >
                      Confirm retire
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setRetiring(null)}
                    >
                      Keep resource
                    </Button>
                  </>
                ) : (
                  <>
                    <span>{resource.name}</span>
                    <span className="calendar-editor__inline-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setRenaming(resource);
                          setRenameValue(resource.name);
                        }}
                      >
                        Rename {resource.name}
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        onClick={() => setRetiring(resource)}
                      >
                        Retire {resource.name}
                      </Button>
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {actionError ? (
          <p className="calendar-editor__inline-error" role="alert">
            {actionError}
          </p>
        ) : null}
      </details>
    </div>
  );
}
