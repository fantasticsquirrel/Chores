import type { CalendarMember, ReminderRule } from "@family-manager/family-api";
import { useId, type ReactElement } from "react";

import {
  Button,
  CheckboxField,
  FormField,
  Select,
  TextArea,
  TextInput,
} from "../../../ui";
import { draftKey, type EditorState, type ReminderDraft } from "./editorState";
import type { EditorCatalogs } from "./catalogTypes";
import { SchoolCatalogFields } from "./SchoolCatalogFields";
import { SourceCatalogFields } from "./SourceCatalogFields";

type Props = {
  state: EditorState;
  members: CalendarMember[];
  catalogs: EditorCatalogs;
  showPrivateFields: boolean;
  canManageDisplay: boolean;
  onChange: (patch: Partial<EditorState>) => void;
};

const CHANNELS: Array<{
  value: ReminderRule["channels"][number];
  label: string;
}> = [
  { value: "in_app", label: "In-app" },
  { value: "browser_push", label: "Browser push" },
  { value: "native_push", label: "Mobile push" },
];

function patchReminder(
  reminders: ReminderDraft[],
  key: string,
  patch: Partial<ReminderDraft>,
): ReminderDraft[] {
  return reminders.map((rule) =>
    rule.key === key ? { ...rule, ...patch } : rule,
  );
}

export function DetailsFields({
  state,
  members,
  catalogs,
  showPrivateFields,
  canManageDisplay,
  onChange,
}: Props): ReactElement {
  const privateNotesHintId = useId();

  return (
    <>
      {showPrivateFields ? (
        <>
          <div className="calendar-editor__section-heading">
            <div>
              <h3>Reminders</h3>
              <p>
                Up to five reminders. Delivery still follows each person’s
                preferences.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              disabled={state.reminders.length >= 5}
              onClick={() =>
                onChange({
                  reminders: [
                    ...state.reminders,
                    {
                      key: draftKey("reminder"),
                      kind: "offset",
                      amount: 15,
                      unit: "minutes",
                      channels: ["in_app"],
                    },
                  ],
                })
              }
            >
              Add reminder
            </Button>
          </div>
          {state.reminders.map((rule, index) => (
            <div className="calendar-editor__repeat-row" key={rule.key}>
              <FormField label={`Reminder ${index + 1}`}>
                <Select
                  value={rule.kind}
                  onChange={(event) =>
                    onChange({
                      reminders: patchReminder(state.reminders, rule.key, {
                        kind: event.target.value as ReminderRule["kind"],
                      }),
                    })
                  }
                >
                  <option value="none">No reminder</option>
                  <option value="at_start">At start</option>
                  <option value="offset">Before event</option>
                  <option value="local_time">At local time</option>
                  <option value="time_to_leave">Time to leave</option>
                </Select>
              </FormField>
              {rule.kind === "offset" || rule.kind === "time_to_leave" ? (
                <>
                  <FormField label="Amount">
                    <TextInput
                      type="number"
                      min={1}
                      max={999}
                      value={rule.amount ?? 15}
                      onChange={(event) =>
                        onChange({
                          reminders: patchReminder(state.reminders, rule.key, {
                            amount: Math.max(
                              1,
                              Number(event.target.value) || 1,
                            ),
                          }),
                        })
                      }
                    />
                  </FormField>
                  <FormField label="Unit">
                    <Select
                      value={rule.unit ?? "minutes"}
                      onChange={(event) =>
                        onChange({
                          reminders: patchReminder(state.reminders, rule.key, {
                            unit: event.target.value as ReminderRule["unit"],
                          }),
                        })
                      }
                    >
                      <option value="minutes">Minutes</option>
                      <option value="hours">Hours</option>
                      <option value="days">Days</option>
                      <option value="weeks">Weeks</option>
                    </Select>
                  </FormField>
                </>
              ) : null}
              {rule.kind === "local_time" ? (
                <FormField label="Local time">
                  <TextInput
                    type="time"
                    value={rule.local_time ?? "09:00"}
                    onChange={(event) =>
                      onChange({
                        reminders: patchReminder(state.reminders, rule.key, {
                          local_time: event.target.value,
                        }),
                      })
                    }
                  />
                </FormField>
              ) : null}
              {rule.kind !== "none" ? (
                <fieldset className="calendar-editor__channel-fieldset">
                  <legend>Channels</legend>
                  {CHANNELS.map((channel) => (
                    <CheckboxField
                      key={channel.value}
                      label={channel.label}
                      checked={rule.channels.includes(channel.value)}
                      onChange={(event) =>
                        onChange({
                          reminders: patchReminder(state.reminders, rule.key, {
                            channels: event.target.checked
                              ? [...rule.channels, channel.value]
                              : rule.channels.filter(
                                  (item) => item !== channel.value,
                                ),
                          }),
                        })
                      }
                    />
                  ))}
                </fieldset>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  onChange({
                    reminders: state.reminders.filter(
                      (item) => item.key !== rule.key,
                    ),
                  })
                }
              >
                Remove reminder
              </Button>
            </div>
          ))}

          <div className="calendar-editor__grid">
            <FormField label="Directions link">
              <TextInput
                type="url"
                inputMode="url"
                value={state.directionsUrl}
                placeholder="https://…"
                onChange={(event) =>
                  onChange({ directionsUrl: event.target.value })
                }
              />
            </FormField>
            <FormField label="Meeting link">
              <TextInput
                type="url"
                inputMode="url"
                value={state.meetingUrl}
                placeholder="https://…"
                onChange={(event) =>
                  onChange({ meetingUrl: event.target.value })
                }
              />
            </FormField>
          </div>
          <FormField label="Private notes">
            <TextArea
              aria-describedby={privateNotesHintId}
              aria-label="Private notes"
              rows={3}
              maxLength={4000}
              value={state.privateNotes}
              onChange={(event) =>
                onChange({ privateNotes: event.target.value })
              }
            />
            <span className="calendar-editor__hint" id={privateNotesHintId}>
              Only the event creator can view and edit these notes.
            </span>
          </FormField>
        </>
      ) : null}

      {canManageDisplay ? (
        <fieldset className="calendar-editor__fieldset">
          <legend>Wall display</legend>
          <p className="calendar-editor__hint">
            Wall display is opt-in and separate from the event audience.
          </p>
          <div className="calendar-editor__choice-row">
            <label>
              <input
                type="radio"
                name="screen-publication"
                checked={state.screenMode === "hidden"}
                onChange={() => onChange({ screenMode: "hidden" })}
              />
              Keep hidden
            </label>
            <label>
              <input
                type="radio"
                name="screen-publication"
                checked={state.screenMode === "title"}
                disabled={state.scope !== "family"}
                onChange={() => onChange({ screenMode: "title" })}
              />
              Show title (family events)
            </label>
            <label>
              <input
                type="radio"
                name="screen-publication"
                checked={state.screenMode === "safe_label"}
                onChange={() => onChange({ screenMode: "safe_label" })}
              />
              Show a safe label
            </label>
          </div>
          {state.screenMode === "safe_label" ? (
            <FormField label="Safe wall label">
              <TextInput
                maxLength={80}
                value={state.screenSafeLabel}
                placeholder="Family plan"
                onChange={(event) =>
                  onChange({ screenSafeLabel: event.target.value })
                }
              />
            </FormField>
          ) : null}
        </fieldset>
      ) : null}

      <SchoolCatalogFields
        state={state}
        members={members}
        enabled={catalogs.canManageSchool}
        loading={catalogs.subjectsLoading}
        error={catalogs.subjectsError}
        subjects={catalogs.subjects}
        onLoad={catalogs.loadSubjects}
        onChange={onChange}
      />
      <SourceCatalogFields
        state={state}
        members={members}
        enabled={catalogs.canLinkSources}
        loading={catalogs.sourcesLoading}
        error={catalogs.sourcesError}
        options={catalogs.sources}
        onLoad={(ids) => void catalogs.loadSources(ids)}
        onChange={onChange}
      />
    </>
  );
}
