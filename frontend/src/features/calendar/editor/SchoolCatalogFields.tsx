import type {
  CalendarMember,
  HomeschoolSubject,
} from "@family-manager/family-api";
import { useEffect, type ReactElement } from "react";

import { CheckboxField, FormField, Select } from "../../../ui";
import type { EditorState } from "./editorState";

type Props = {
  state: EditorState;
  members: CalendarMember[];
  enabled: boolean;
  loading: boolean;
  error: string | null;
  subjects: HomeschoolSubject[];
  onLoad: () => void;
  onChange: (patch: Partial<EditorState>) => void;
};

export function SchoolCatalogFields({
  state,
  members,
  enabled,
  loading,
  error,
  subjects,
  onLoad,
  onChange,
}: Props): ReactElement | null {
  useEffect(() => {
    if (enabled && state.schoolEnabled) void onLoad();
  }, [enabled, onLoad, state.schoolEnabled]);

  if (!enabled) return null;
  const attendingChildren = members.filter(
    (member) =>
      member.kind === "child" && Boolean(state.participantRoles[member.id]),
  );

  return (
    <fieldset className="calendar-editor__fieldset">
      <legend>School plan</legend>
      <p className="calendar-editor__hint">
        A plan appears in Attendance but does not record attendance.
      </p>
      <CheckboxField
        label="Homeschool plan"
        checked={state.schoolEnabled}
        onChange={(event) => {
          const checked = event.target.checked;
          onChange({
            schoolEnabled: checked,
            schoolTouched: true,
            ...(!checked ? { schoolStudents: [], schoolSubjects: [] } : {}),
          });
        }}
      />
      {state.schoolEnabled ? (
        <>
          {attendingChildren.length ? (
            <div className="calendar-editor__people-grid">
              {attendingChildren.map((member) => (
                <label
                  className="calendar-editor__person-choice"
                  key={member.id}
                >
                  <input
                    type="checkbox"
                    checked={state.schoolStudents.includes(member.id)}
                    onChange={(event) =>
                      onChange({
                        schoolTouched: true,
                        schoolStudents: event.target.checked
                          ? [...state.schoolStudents, member.id]
                          : state.schoolStudents.filter(
                              (id) => id !== member.id,
                            ),
                      })
                    }
                  />
                  <span
                    className="calendar-editor__avatar"
                    style={{ backgroundColor: member.accent }}
                    aria-hidden="true"
                  />
                  {member.display_name} student
                </label>
              ))}
            </div>
          ) : (
            <p className="calendar-editor__warning">
              Choose a child under People attending first.
            </p>
          )}
          <FormField label="School subjects">
            <Select
              aria-label="School subjects"
              multiple
              size={Math.min(5, Math.max(2, subjects.length))}
              value={state.schoolSubjects}
              disabled={loading}
              onChange={(event) =>
                onChange({
                  schoolTouched: true,
                  schoolSubjects: Array.from(
                    event.currentTarget.selectedOptions,
                    (option) => option.value,
                  ),
                })
              }
            >
              {subjects.map((subject) => (
                <option key={subject.id} value={String(subject.id)}>
                  {subject.name}
                </option>
              ))}
            </Select>
            <span className="calendar-editor__hint">
              Optional. Use Ctrl or Command to choose more than one.
            </span>
          </FormField>
          {loading ? <p role="status">Loading school subjects…</p> : null}
          {error ? (
            <p className="calendar-editor__inline-error" role="alert">
              School subjects could not be loaded. Your event edits are
              preserved.
            </p>
          ) : null}
        </>
      ) : null}
    </fieldset>
  );
}
