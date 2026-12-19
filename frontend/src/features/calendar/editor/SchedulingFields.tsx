import type {
  AvailabilityResponse,
  CalendarMember,
  Weekday,
} from "@family-manager/family-api";
import type { ReactElement } from "react";

import { Button, FormField, Select, TextInput } from "../../../ui";
import type { EditorCatalogs } from "./catalogTypes";
import { memberLabel } from "./editorAvailability";
import {
  draftKey,
  WEEKDAYS,
  WEEKDAY_LABELS,
  type EditorState,
} from "./editorState";
import { ResourceCatalogFields } from "./ResourceCatalogFields";

type Props = {
  state: EditorState;
  members: CalendarMember[];
  catalogs: EditorCatalogs;
  availability: AvailabilityResponse | null;
  checking: boolean;
  checkError: string | null;
  conflictsAcknowledged: boolean;
  onChange: (patch: Partial<EditorState>) => void;
  onCheck: () => void;
  onAcknowledgeConflicts: (acknowledged: boolean) => void;
  onApplyAlternative: (start: string, end: string, timezone: string) => void;
};

function toggleDay(days: Weekday[], day: Weekday): Weekday[] {
  return days.includes(day)
    ? days.filter((item) => item !== day)
    : [...days, day];
}

export function SchedulingFields({
  state,
  members,
  catalogs,
  availability,
  checking,
  checkError,
  conflictsAcknowledged,
  onChange,
  onCheck,
  onAcknowledgeConflicts,
  onApplyAlternative,
}: Props): ReactElement {
  const firstDriver =
    members.find((member) => state.participantRoles[member.id] === "driver") ??
    members.find((member) => member.can_schedule);
  const localStart = `${state.startDate}T${state.startTime}`;
  const localEnd = `${state.endDate}T${state.endTime}`;

  return (
    <>
      <div className="calendar-editor__section-heading">
        <div>
          <h3>Transport</h3>
          <p>
            Pickup and drop-off times are checked separately from the event.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          disabled={!firstDriver || state.allDay}
          onClick={() => {
            if (!firstDriver) return;
            onChange({
              transportLegs: [
                ...state.transportLegs,
                {
                  key: draftKey("transport"),
                  driver_member_id: firstDriver.id,
                  kind: "round_trip",
                  start: localStart,
                  end: localEnd,
                  timezone: state.timezone,
                  resource_ids: [],
                },
              ],
            });
          }}
        >
          Add transport
        </Button>
      </div>
      {state.transportLegs.map((leg, index) => (
        <div className="calendar-editor__repeat-row" key={leg.key}>
          <FormField label={`Transport ${index + 1} driver`}>
            <Select
              value={leg.driver_member_id}
              onChange={(event) =>
                onChange({
                  transportLegs: state.transportLegs.map((item) =>
                    item.key === leg.key
                      ? { ...item, driver_member_id: event.target.value }
                      : item,
                  ),
                })
              }
            >
              {members
                .filter((member) => member.can_schedule)
                .map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.display_name}
                  </option>
                ))}
            </Select>
          </FormField>
          <FormField label="Trip">
            <Select
              value={leg.kind}
              onChange={(event) =>
                onChange({
                  transportLegs: state.transportLegs.map((item) =>
                    item.key === leg.key
                      ? {
                          ...item,
                          kind: event.target.value as typeof leg.kind,
                        }
                      : item,
                  ),
                })
              }
            >
              <option value="dropoff">Drop-off</option>
              <option value="pickup">Pickup</option>
              <option value="round_trip">Round trip</option>
              <option value="other">Other</option>
            </Select>
          </FormField>
          <FormField label="Starts">
            <TextInput
              type="datetime-local"
              value={leg.start}
              onChange={(event) =>
                onChange({
                  transportLegs: state.transportLegs.map((item) =>
                    item.key === leg.key
                      ? { ...item, start: event.target.value }
                      : item,
                  ),
                })
              }
            />
          </FormField>
          <FormField label="Ends">
            <TextInput
              type="datetime-local"
              value={leg.end}
              onChange={(event) =>
                onChange({
                  transportLegs: state.transportLegs.map((item) =>
                    item.key === leg.key
                      ? { ...item, end: event.target.value }
                      : item,
                  ),
                })
              }
            />
          </FormField>
          {catalogs.resources.length ? (
            <FormField label={`Transport ${index + 1} resources`}>
              <Select
                multiple
                size={Math.min(4, catalogs.resources.length)}
                value={leg.resource_ids}
                onChange={(event) =>
                  onChange({
                    transportLegs: state.transportLegs.map((item) =>
                      item.key === leg.key
                        ? {
                            ...item,
                            resource_ids: Array.from(
                              event.currentTarget.selectedOptions,
                              (option) => option.value,
                            ),
                          }
                        : item,
                    ),
                  })
                }
              >
                {catalogs.resources.map((resource) => (
                  <option key={resource.id} value={resource.id}>
                    {resource.name}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              onChange({
                transportLegs: state.transportLegs.filter(
                  (item) => item.key !== leg.key,
                ),
              })
            }
          >
            Remove transport
          </Button>
        </div>
      ))}

      <ResourceCatalogFields
        state={state}
        resources={catalogs.resources}
        loading={catalogs.resourcesLoading}
        error={catalogs.resourcesError}
        canManage={catalogs.canManageResources}
        onLoad={() => void catalogs.loadResources()}
        onChange={onChange}
        onCreate={catalogs.createResource}
        onRename={catalogs.renameResource}
        onRetire={catalogs.retireResource}
      />

      <div className="calendar-editor__search-panel">
        <div className="calendar-editor__section-heading">
          <div>
            <h3>Find a time</h3>
            <p>
              Search required people, optional people, drivers, and
              reservations.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={onCheck}
            disabled={checking}
          >
            {checking ? "Checking…" : "Check time"}
          </Button>
        </div>
        <div className="calendar-editor__grid calendar-editor__grid--three">
          <FormField label="Search from">
            <TextInput
              type="date"
              value={state.searchStart}
              onChange={(event) =>
                onChange({ searchStart: event.target.value })
              }
            />
          </FormField>
          <FormField label="Search until">
            <TextInput
              type="date"
              value={state.searchEnd}
              onChange={(event) => onChange({ searchEnd: event.target.value })}
            />
          </FormField>
          <FormField label="Earliest time">
            <TextInput
              type="time"
              value={state.earliestTime}
              onChange={(event) =>
                onChange({ earliestTime: event.target.value })
              }
            />
          </FormField>
          <FormField label="Latest time">
            <TextInput
              type="time"
              value={state.latestTime}
              onChange={(event) => onChange({ latestTime: event.target.value })}
            />
          </FormField>
          <FormField label="Buffer before (minutes)">
            <TextInput
              type="number"
              min={0}
              max={1440}
              value={state.bufferBefore}
              onChange={(event) =>
                onChange({
                  bufferBefore: Math.max(0, Number(event.target.value) || 0),
                })
              }
            />
          </FormField>
          <FormField label="Buffer after (minutes)">
            <TextInput
              type="number"
              min={0}
              max={1440}
              value={state.bufferAfter}
              onChange={(event) =>
                onChange({
                  bufferAfter: Math.max(0, Number(event.target.value) || 0),
                })
              }
            />
          </FormField>
        </div>
        <fieldset className="calendar-editor__subfieldset">
          <legend>Preferred days</legend>
          <div className="calendar-editor__weekday-grid">
            {WEEKDAYS.map((day) => (
              <label className="calendar-editor__day-choice" key={day}>
                <input
                  type="checkbox"
                  checked={state.preferredWeekdays.includes(day)}
                  onChange={() =>
                    onChange({
                      preferredWeekdays: toggleDay(
                        state.preferredWeekdays,
                        day,
                      ),
                    })
                  }
                />
                <span>{WEEKDAY_LABELS[day]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="calendar-editor__availability" aria-live="polite">
          {checkError ? (
            <p className="calendar-editor__inline-error">{checkError}</p>
          ) : null}
          {availability && !availability.checked_horizon.complete ? (
            <p className="calendar-editor__warning">
              Availability is incomplete. Treat unverified time as unknown.
            </p>
          ) : null}
          {availability?.conflicts.length === 0 &&
          availability.checked_horizon.complete ? (
            <p className="calendar-editor__clear">
              No conflicts found in the checked range.
            </p>
          ) : null}
          {availability?.conflicts.length ? (
            <div>
              <h4>Conflicts to review</h4>
              <ul>
                {availability.conflicts.map((conflict, index) => (
                  <li
                    key={`${conflict.subject_kind}-${conflict.subject_id ?? index}-${conflict.start}`}
                  >
                    <strong>{conflict.label}</strong>{" "}
                    <span>
                      (
                      {conflict.subject_kind === "member"
                        ? memberLabel(members, conflict.subject_id)
                        : "Shared resource"}
                      , {conflict.start}–{conflict.end})
                    </span>
                  </li>
                ))}
              </ul>
              <label className="calendar-editor__conflict-acknowledgement">
                <input
                  type="checkbox"
                  checked={conflictsAcknowledged}
                  onChange={(event) =>
                    onAcknowledgeConflicts(event.target.checked)
                  }
                />
                <span>
                  I reviewed these conflicts and still want to use this time.
                </span>
              </label>
            </div>
          ) : null}
          {availability?.alternatives.length ? (
            <div>
              <h4>Other times</h4>
              <ul className="calendar-editor__alternatives">
                {availability.alternatives.map((alternative) => (
                  <li key={`${alternative.start}-${alternative.end}`}>
                    <span>
                      {alternative.start}–{alternative.end}
                      {alternative.optional_clash_count
                        ? ` · ${alternative.optional_clash_count} optional clash(es)`
                        : ""}
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        onApplyAlternative(
                          alternative.start,
                          alternative.end,
                          alternative.timezone,
                        )
                      }
                    >
                      Use this time
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
