import type { RecurrenceRule, Weekday } from "@family-manager/family-api";
import { useState, type ReactElement } from "react";

import { Button, FormField, Select, TextInput } from "../../../ui";
import { WEEKDAYS, WEEKDAY_LABELS } from "./editorState";
import type { RecurrencePreview } from "./types";

type Props = {
  value: RecurrenceRule;
  onChange: (value: RecurrenceRule) => void;
  preview: RecurrencePreview | null;
  loading: boolean;
  error: string | null;
};

function parseNumbers(
  value: string,
  minimum: number,
  maximum: number,
): number[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => Number(item.trim()))
        .filter(
          (item) =>
            Number.isInteger(item) && item >= minimum && item <= maximum,
        ),
    ),
  ];
}

function DateList({
  label,
  values,
  onChange,
}: {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
}): ReactElement {
  const [draft, setDraft] = useState("");
  return (
    <div className="calendar-editor__date-list">
      <FormField label={label}>
        <div className="calendar-editor__inline-control">
          <input
            className="ui-control ui-input ui-control--compact"
            type="date"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            variant="secondary"
            type="button"
            disabled={!draft || values.includes(draft)}
            onClick={() => {
              onChange([...values, draft].sort());
              setDraft("");
            }}
          >
            Add date
          </Button>
        </div>
      </FormField>
      {values.length > 0 ? (
        <ul className="calendar-editor__compact-list">
          {values.map((date) => (
            <li key={date}>
              <span>{date}</span>
              <button
                type="button"
                className="calendar-editor__text-action"
                aria-label={`Remove ${date} from ${label.toLowerCase()}`}
                onClick={() =>
                  onChange(values.filter((value) => value !== date))
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function RecurrenceFields({
  value,
  onChange,
  preview,
  loading,
  error,
}: Props): ReactElement {
  function patch(changes: Partial<RecurrenceRule>): void {
    onChange({ ...value, ...changes });
  }

  function toggleWeekday(day: Weekday): void {
    patch({
      weekdays: value.weekdays.includes(day)
        ? value.weekdays.filter((item) => item !== day)
        : [...value.weekdays, day],
    });
  }

  return (
    <div className="calendar-editor__recurrence-fields">
      <div className="calendar-editor__grid calendar-editor__grid--three">
        <FormField label="Repeats">
          <Select
            value={value.frequency}
            onChange={(event) =>
              patch({
                frequency: event.target.value as RecurrenceRule["frequency"],
              })
            }
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly</option>
          </Select>
        </FormField>
        <FormField label="Every">
          <TextInput
            type="number"
            min={1}
            max={99}
            inputMode="numeric"
            value={value.interval}
            onChange={(event) =>
              patch({ interval: Math.max(1, Number(event.target.value) || 1) })
            }
          />
        </FormField>
        <div className="calendar-editor__interval-unit" aria-hidden="true">
          {value.frequency === "daily"
            ? "day(s)"
            : value.frequency === "weekly"
              ? "week(s)"
              : value.frequency === "monthly"
                ? "month(s)"
                : "year(s)"}
        </div>
      </div>

      {value.frequency === "weekly" ? (
        <fieldset className="calendar-editor__subfieldset">
          <legend>Days of the week</legend>
          <div className="calendar-editor__weekday-grid">
            {WEEKDAYS.map((day) => (
              <label key={day} className="calendar-editor__day-choice">
                <input
                  type="checkbox"
                  checked={value.weekdays.includes(day)}
                  onChange={() => toggleWeekday(day)}
                />
                <span>{WEEKDAY_LABELS[day]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {value.frequency === "monthly" ? (
        <div className="calendar-editor__grid calendar-editor__grid--three">
          <FormField label="Month dates (comma-separated)">
            <TextInput
              value={value.month_days.join(", ")}
              placeholder="1, 15, 31"
              onChange={(event) =>
                patch({ month_days: parseNumbers(event.target.value, 1, 31) })
              }
            />
          </FormField>
          <FormField label="Or ordinal">
            <Select
              value={value.ordinal_weekday?.ordinal ?? ""}
              onChange={(event) => {
                const ordinal = Number(event.target.value) as
                  | 1
                  | 2
                  | 3
                  | 4
                  | -1;
                patch({
                  ordinal_weekday: event.target.value
                    ? {
                        ordinal,
                        weekday: value.ordinal_weekday?.weekday ?? "MO",
                      }
                    : undefined,
                });
              }}
            >
              <option value="">No ordinal</option>
              <option value="1">First</option>
              <option value="2">Second</option>
              <option value="3">Third</option>
              <option value="4">Fourth</option>
              <option value="-1">Last</option>
            </Select>
          </FormField>
          <FormField label="Weekday">
            <Select
              disabled={!value.ordinal_weekday}
              value={value.ordinal_weekday?.weekday ?? "MO"}
              onChange={(event) =>
                patch({
                  ordinal_weekday: {
                    ordinal: value.ordinal_weekday?.ordinal ?? 1,
                    weekday: event.target.value as Weekday,
                  },
                })
              }
            >
              {WEEKDAYS.map((day) => (
                <option key={day} value={day}>
                  {WEEKDAY_LABELS[day]}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      ) : null}

      {value.frequency === "yearly" ? (
        <FormField label="Months (comma-separated numbers)">
          <TextInput
            value={value.months.join(", ")}
            placeholder="1, 6, 12"
            onChange={(event) =>
              patch({ months: parseNumbers(event.target.value, 1, 12) })
            }
          />
        </FormField>
      ) : null}

      <fieldset className="calendar-editor__subfieldset">
        <legend>Ends</legend>
        <div className="calendar-editor__end-options">
          <label>
            <input
              type="radio"
              name="recurrence-end"
              checked={value.end.kind === "never"}
              onChange={() => patch({ end: { kind: "never" } })}
            />
            Never
          </label>
          <label>
            <input
              type="radio"
              name="recurrence-end"
              checked={value.end.kind === "on_date"}
              onChange={() => patch({ end: { kind: "on_date", date: "" } })}
            />
            On date
          </label>
          {value.end.kind === "on_date" ? (
            <input
              className="ui-control ui-input ui-control--compact"
              aria-label="Recurrence end date"
              type="date"
              value={value.end.date}
              onChange={(event) =>
                patch({ end: { kind: "on_date", date: event.target.value } })
              }
            />
          ) : null}
          <label>
            <input
              type="radio"
              name="recurrence-end"
              checked={value.end.kind === "after_count"}
              onChange={() =>
                patch({ end: { kind: "after_count", count: 10 } })
              }
            />
            After
          </label>
          {value.end.kind === "after_count" ? (
            <input
              className="ui-control ui-input ui-control--compact calendar-editor__short-number"
              aria-label="Number of occurrences"
              type="number"
              min={1}
              max={500}
              value={value.end.count}
              onChange={(event) =>
                patch({
                  end: {
                    kind: "after_count",
                    count: Math.max(1, Number(event.target.value) || 1),
                  },
                })
              }
            />
          ) : null}
        </div>
      </fieldset>

      <details className="calendar-editor__nested-details">
        <summary>Calendar edge cases and exceptions</summary>
        <p className="calendar-editor__hint">
          Repeats stay at the local wall-clock time in the selected timezone.
          Skipped or shifted dates are shown in the preview before saving.
        </p>
        <div className="calendar-editor__grid calendar-editor__grid--three">
          <FormField label="Repeated ambiguous time">
            <Select
              value={value.ambiguous_time}
              onChange={(event) =>
                patch({
                  ambiguous_time: event.target.value as "earlier" | "later",
                })
              }
            >
              <option value="earlier">Use earlier time</option>
              <option value="later">Use later time</option>
            </Select>
          </FormField>
          <FormField label="Missing month date">
            <Select
              value={value.short_month}
              onChange={(event) =>
                patch({
                  short_month: event.target.value as "skip" | "last_day",
                })
              }
            >
              <option value="skip">Skip that month</option>
              <option value="last_day">Use last day</option>
            </Select>
          </FormField>
          <FormField label="February 29">
            <Select
              value={value.leap_day}
              onChange={(event) =>
                patch({
                  leap_day: event.target.value as RecurrenceRule["leap_day"],
                })
              }
            >
              <option value="leap_years_only">Leap years only</option>
              <option value="feb_28">Use February 28</option>
              <option value="mar_1">Use March 1</option>
            </Select>
          </FormField>
        </div>
        <p className="calendar-editor__hint">
          A local time that does not exist when clocks move forward is skipped.
        </p>
        <div className="calendar-editor__grid">
          <DateList
            label="Skip dates, including holidays"
            values={value.excluded_dates}
            onChange={(excluded_dates) => patch({ excluded_dates })}
          />
          <DateList
            label="Additional dates"
            values={value.additional_dates}
            onChange={(additional_dates) => patch({ additional_dates })}
          />
        </div>
      </details>

      <div className="calendar-editor__preview" aria-live="polite">
        <strong>Next occurrences</strong>
        {loading ? <p>Checking the next dates…</p> : null}
        {error ? (
          <p className="calendar-editor__inline-error">{error}</p>
        ) : null}
        {!loading && preview?.occurrences.length ? (
          <ol>
            {preview.occurrences.map((occurrence) => (
              <li key={occurrence.original_occurrence_key}>
                {occurrence.start} to {occurrence.end}
              </li>
            ))}
          </ol>
        ) : null}
        {preview?.warnings.map((warning, index) => (
          <p
            className="calendar-editor__warning"
            key={`${warning.code}-${warning.date ?? index}`}
          >
            {warning.date ? `${warning.date}: ` : ""}
            {warning.message}
          </p>
        ))}
      </div>
    </div>
  );
}
