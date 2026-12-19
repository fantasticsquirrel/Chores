import type { ReactElement } from "react";

import {
  CheckboxField,
  FormField,
  Select,
  TextArea,
  TextInput,
} from "../../../ui";
import { addCalendarDays, type EditorState } from "./editorState";

type Props = {
  state: EditorState;
  errors: Record<string, string>;
  onChange: (patch: Partial<EditorState>) => void;
};

export function EventBasics({ state, errors, onChange }: Props): ReactElement {
  return (
    <>
      <div className="calendar-editor__grid">
        <FormField label="Title" className="calendar-editor__wide">
          <TextInput
            autoComplete="off"
            autoFocus={false}
            maxLength={160}
            value={state.title}
            aria-invalid={Boolean(errors.title)}
            aria-describedby={errors.title ? "calendar-title-error" : undefined}
            onChange={(event) => onChange({ title: event.target.value })}
          />
          {errors.title ? (
            <span
              id="calendar-title-error"
              className="calendar-editor__field-error"
            >
              {errors.title}
            </span>
          ) : null}
        </FormField>
        <CheckboxField
          className="calendar-editor__all-day"
          label="All day"
          checked={state.allDay}
          onChange={(event) =>
            onChange({
              allDay: event.target.checked,
              ...(event.target.checked && state.endDate <= state.startDate
                ? { endDate: addCalendarDays(state.startDate, 1) }
                : {}),
            })
          }
        />
        <div className="calendar-editor__date-time-field">
          <span className="ui-field-label">Starts</span>
          <TextInput
            aria-label="Start date"
            type="date"
            value={state.startDate}
            aria-invalid={Boolean(errors.start)}
            aria-describedby={errors.start ? "calendar-start-error" : undefined}
            onChange={(event) =>
              onChange({
                startDate: event.target.value,
                searchStart: event.target.value,
                ...(state.allDay && state.endDate <= event.target.value
                  ? { endDate: addCalendarDays(event.target.value, 1) }
                  : {}),
              })
            }
          />
          {!state.allDay ? (
            <TextInput
              aria-label="Starts"
              type="time"
              value={state.startTime}
              onChange={(event) => onChange({ startTime: event.target.value })}
            />
          ) : null}
          {errors.start ? (
            <span
              id="calendar-start-error"
              className="calendar-editor__field-error"
            >
              {errors.start}
            </span>
          ) : null}
        </div>
        <div className="calendar-editor__date-time-field">
          <span className="ui-field-label">
            {state.allDay ? "Ends (exclusive)" : "Ends"}
          </span>
          <TextInput
            aria-label={state.allDay ? "Ends (exclusive)" : "End date"}
            type="date"
            value={state.endDate}
            aria-invalid={Boolean(errors.end)}
            aria-describedby={errors.end ? "calendar-end-error" : undefined}
            onChange={(event) => onChange({ endDate: event.target.value })}
          />
          {!state.allDay ? (
            <TextInput
              aria-label="Ends"
              type="time"
              value={state.endTime}
              onChange={(event) => onChange({ endTime: event.target.value })}
            />
          ) : null}
          {errors.end ? (
            <span
              id="calendar-end-error"
              className="calendar-editor__field-error"
            >
              {errors.end}
            </span>
          ) : null}
        </div>
        <FormField label="Timezone">
          <TextInput
            value={state.timezone}
            spellCheck={false}
            aria-invalid={Boolean(errors.timezone)}
            aria-describedby={
              errors.timezone ? "calendar-zone-error" : undefined
            }
            onChange={(event) => onChange({ timezone: event.target.value })}
          />
          {errors.timezone ? (
            <span
              id="calendar-zone-error"
              className="calendar-editor__field-error"
            >
              {errors.timezone}
            </span>
          ) : null}
        </FormField>
      </div>
      <p className="calendar-editor__hint">
        Times stay on the selected timezone’s clock. An all-day end is the first
        day not included.
      </p>
      {!state.allDay ? (
        <details className="calendar-editor__nested-details">
          <summary>Daylight-saving time choice</summary>
          <p className="calendar-editor__hint">
            Use the later option only when this local clock time happens twice.
          </p>
          <div className="calendar-editor__grid">
            <FormField label="Start clock occurrence">
              <Select
                value={state.startOffsetChoice}
                onChange={(event) =>
                  onChange({
                    startOffsetChoice: event.target.value as
                      | "earlier"
                      | "later",
                  })
                }
              >
                <option value="earlier">Earlier</option>
                <option value="later">Later</option>
              </Select>
            </FormField>
            <FormField label="End clock occurrence">
              <Select
                value={state.endOffsetChoice}
                onChange={(event) =>
                  onChange({
                    endOffsetChoice: event.target.value as "earlier" | "later",
                  })
                }
              >
                <option value="earlier">Earlier</option>
                <option value="later">Later</option>
              </Select>
            </FormField>
          </div>
        </details>
      ) : null}
      <div className="calendar-editor__grid calendar-editor__grid--three">
        <FormField label="Availability">
          <Select
            value={state.busyMode}
            onChange={(event) =>
              onChange({
                busyMode: event.target.value as EditorState["busyMode"],
              })
            }
          >
            <option value="busy">Busy</option>
            <option value="tentative">Tentative</option>
            <option value="free">Free</option>
          </Select>
        </FormField>
        <FormField label="Place">
          <TextInput
            maxLength={240}
            value={state.place}
            onChange={(event) => onChange({ place: event.target.value })}
          />
        </FormField>
        <FormField label="Tags">
          <TextInput
            name="tags"
            value={state.tags}
            placeholder="school, sports"
            onChange={(event) => onChange({ tags: event.target.value })}
          />
        </FormField>
      </div>
      <FormField label="Description">
        <TextArea
          rows={3}
          maxLength={4000}
          value={state.description}
          onChange={(event) => onChange({ description: event.target.value })}
        />
      </FormField>
    </>
  );
}
