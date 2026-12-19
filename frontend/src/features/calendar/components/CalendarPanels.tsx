import type {
  CalendarFilter,
  CalendarIcsImportPreview,
  CalendarReminderPreferences,
  CalendarViewMode,
  EventBusyMode,
  EventScope,
} from "@family-manager/family-api";
import type {
  CalendarImportReview,
  CalendarImportReviewItem,
  CalendarImportTimezoneChoices,
} from "@family-manager/family-api/models/calendar-import-review";
import { initialCalendarImportReview } from "@family-manager/family-api/models/calendar-import-review";
import type { ChangeEvent, ReactElement } from "react";

import { CalendarDialog } from "./CalendarDialog";
import { CalendarImportReview as CalendarImportReviewPanel } from "./CalendarImportReview";
import { CalendarExportConsentControls } from "./CalendarExportConsentControls";
import { CalendarReminderPreferencesSection } from "./CalendarReminderPreferencesSection";
import { useCalendarExportConsent } from "../hooks/useCalendarExportConsent";

export function CalendarFiltersDialog({
  filter,
  onChange,
  onClose,
}: {
  filter: CalendarFilter;
  onChange: (filter: CalendarFilter) => void;
  onClose: () => void;
}): ReactElement {
  function toggle<T extends string>(values: T[], value: T): T[] {
    return values.includes(value)
      ? values.filter((item) => item !== value)
      : [...values, value];
  }
  return (
    <CalendarDialog
      title="Calendar filters"
      eyebrow="Refine this view"
      onClose={onClose}
    >
      <div className="calendar-form-stack">
        <fieldset>
          <legend>People match</legend>
          {(["any", "together", "only"] as const).map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="member-match"
                value={value}
                checked={filter.member_match === value}
                onChange={() => onChange({ ...filter, member_match: value })}
              />{" "}
              {value === "any"
                ? "Any selected person"
                : value === "together"
                  ? "Together — all selected people attend"
                  : "Only these people"}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={filter.include_visible_to}
              onChange={(event) =>
                onChange({
                  ...filter,
                  include_visible_to: event.target.checked,
                })
              }
            />{" "}
            Also visible to selected people
          </label>
        </fieldset>
        <fieldset>
          <legend>Scope</legend>
          {(["personal", "selected", "family"] as EventScope[]).map((scope) => (
            <label key={scope}>
              <input
                type="checkbox"
                checked={filter.scopes.includes(scope)}
                onChange={() =>
                  onChange({ ...filter, scopes: toggle(filter.scopes, scope) })
                }
              />{" "}
              {scope}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Availability</legend>
          {(["busy", "free", "tentative"] as EventBusyMode[]).map((mode) => (
            <label key={mode}>
              <input
                type="checkbox"
                checked={filter.busy_modes.includes(mode)}
                onChange={() =>
                  onChange({
                    ...filter,
                    busy_modes: toggle(filter.busy_modes, mode),
                  })
                }
              />{" "}
              {mode}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={filter.conflict === true}
              onChange={(event) =>
                onChange({
                  ...filter,
                  conflict: event.target.checked ? true : undefined,
                })
              }
            />{" "}
            Conflicts only
          </label>
        </fieldset>
        <label className="calendar-field">
          Tags{" "}
          <input
            value={filter.tags.join(", ")}
            placeholder="school, sports"
            onChange={(event) =>
              onChange({
                ...filter,
                tags: event.target.value
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean),
              })
            }
          />
        </label>
        <label className="calendar-field">
          Location contains{" "}
          <input
            value={filter.location_query ?? ""}
            onChange={(event) =>
              onChange({
                ...filter,
                location_query: event.target.value || undefined,
              })
            }
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={filter.homeschool_only}
            onChange={(event) =>
              onChange({ ...filter, homeschool_only: event.target.checked })
            }
          />{" "}
          Homeschool plans only
        </label>
        <label>
          <input
            type="checkbox"
            checked={filter.show_completed_chores}
            onChange={(event) =>
              onChange({
                ...filter,
                show_completed_chores: event.target.checked,
              })
            }
          />{" "}
          Include completed chores
        </label>
      </div>
      <footer className="calendar-dialog__actions">
        <button
          type="button"
          onClick={() =>
            onChange({
              member_ids: filter.member_ids,
              member_match: "any",
              include_visible_to: false,
              layers: ["events"],
              scopes: [],
              tags: [],
              statuses: [],
              busy_modes: [],
              homeschool_only: false,
              show_completed_chores: false,
            })
          }
        >
          Clear filters
        </button>
        <button
          type="button"
          className="calendar-primary-button"
          onClick={onClose}
        >
          Done
        </button>
      </footer>
    </CalendarDialog>
  );
}

export type CalendarToolsProps = {
  mode: CalendarViewMode;
  weekStart: "SU" | "MO";
  timeFormat: "12h" | "24h";
  viewName: string;
  preferences: CalendarReminderPreferences | null;
  importPreview: CalendarIcsImportPreview | null;
  importReview?: CalendarImportReview;
  importTimezoneChoices?: CalendarImportTimezoneChoices;
  busy: boolean;
  message: string | null;
  printError?: string | null;
  onClose: () => void;
  onWeekStartChange: (value: "SU" | "MO") => void;
  onTimeFormatChange: (value: "12h" | "24h") => void;
  onViewNameChange: (value: string) => void;
  onSaveView: () => void;
  onPreferenceChange: (changes: Partial<CalendarReminderPreferences>) => void;
  onSavePreferences: () => void;
  onSetBrowserPush: (enabled: boolean) => void;
  onImportFile: (file: File) => void;
  onImportReviewChange?: (
    itemId: string,
    change: Partial<CalendarImportReviewItem>,
  ) => void;
  onImportTimezoneChoice?: (sourceTzid: string, timezone: string) => void;
  onCommitImport: () => void;
  onExport: () => void;
  onPrint: () => void;
};

export function CalendarToolsDialog(props: CalendarToolsProps): ReactElement {
  const consent = useCalendarExportConsent();

  async function printAuthorizedCopy(): Promise<void> {
    if (
      props.busy ||
      consent.loading ||
      consent.changingMemberId !== null ||
      !consent.allowed
    )
      return;
    if (!consent.isChild) {
      props.onPrint();
      return;
    }
    const current = await consent.refresh();
    if (current?.items[0]?.allowed) props.onPrint();
  }

  return (
    <CalendarDialog
      title="Calendar settings"
      eyebrow="Views, alerts & portability"
      onClose={props.onClose}
      className="calendar-dialog--wide"
    >
      {props.message ? (
        <p role="status" className="calendar-callout">
          {props.message}
        </p>
      ) : null}
      {props.printError ? (
        <p role="alert" className="calendar-callout">
          {props.printError}
        </p>
      ) : null}
      <div className="calendar-settings-grid">
        <section>
          <h3>Display</h3>
          <label className="calendar-field">
            Week starts{" "}
            <select
              value={props.weekStart}
              onChange={(event) =>
                props.onWeekStartChange(event.target.value as "SU" | "MO")
              }
            >
              <option value="SU">Sunday</option>
              <option value="MO">Monday</option>
            </select>
          </label>
          <label className="calendar-field">
            Time format{" "}
            <select
              value={props.timeFormat}
              onChange={(event) =>
                props.onTimeFormatChange(event.target.value as "12h" | "24h")
              }
            >
              <option value="12h">12-hour</option>
              <option value="24h">24-hour</option>
            </select>
          </label>
          <label className="calendar-field">
            Saved view name{" "}
            <input
              value={props.viewName}
              maxLength={60}
              placeholder="School week"
              onChange={(event) => props.onViewNameChange(event.target.value)}
            />
          </label>
          <button
            type="button"
            onClick={props.onSaveView}
            disabled={props.busy || !props.viewName.trim()}
          >
            Save current {props.mode} view
          </button>
        </section>
        {props.preferences ? (
          <CalendarReminderPreferencesSection
            preferences={props.preferences}
            busy={props.busy}
            onPreferenceChange={props.onPreferenceChange}
            onSavePreferences={props.onSavePreferences}
            onSetBrowserPush={props.onSetBrowserPush}
          />
        ) : (
          <section>
            <h3>Calendar reminders</h3>
            <p role="status">Reminder preferences are unavailable.</p>
          </section>
        )}
        {!consent.isChild ? (
          <section>
            <h3>Import iCalendar</h3>
            <p>
              Review dates, time zones, repeats, duplicates and conflicts before
              anything is added.
            </p>
            <label className="calendar-file-button">
              Choose .ics file
              <input
                type="file"
                accept=".ics,text/calendar"
                onChange={(event: ChangeEvent<HTMLInputElement>) => {
                  const file = event.target.files?.[0];
                  if (file) props.onImportFile(file);
                }}
              />
            </label>
            {props.importPreview ? (
              <CalendarImportReviewPanel
                preview={props.importPreview}
                review={
                  props.importReview ??
                  initialCalendarImportReview(props.importPreview)
                }
                timezoneChoices={props.importTimezoneChoices ?? {}}
                busy={props.busy}
                canPublish
                onReviewChange={props.onImportReviewChange ?? (() => undefined)}
                onTimezoneChoice={
                  props.onImportTimezoneChoice ?? (() => undefined)
                }
                onCommit={props.onCommitImport}
              />
            ) : null}
          </section>
        ) : null}
        <section>
          <h3>Take a copy</h3>
          <p>
            Export uses the current date range and filters. Downloaded files
            cannot be revoked.
          </p>
          {consent.loading ? (
            <p role="status">Checking export permission…</p>
          ) : null}
          {consent.error ? <p role="alert">{consent.error}</p> : null}
          {consent.isChild && !consent.loading && !consent.allowed ? (
            <p role="status">
              File export and in-app printing are unavailable until a managing
              parent allows them.
            </p>
          ) : null}
          {consent.state ? (
            <CalendarExportConsentControls
              state={consent.state}
              changingMemberId={consent.changingMemberId}
              onChange={(item, allowed) => void consent.update(item, allowed)}
            />
          ) : null}
          <div className="calendar-inline-actions">
            <button
              type="button"
              onClick={props.onExport}
              disabled={props.busy || consent.loading || !consent.allowed}
            >
              Export .ics
            </button>
            <button
              type="button"
              onClick={() => void printAuthorizedCopy()}
              disabled={
                props.busy ||
                consent.loading ||
                consent.changingMemberId !== null ||
                !consent.allowed
              }
            >
              Print current view
            </button>
          </div>
          <p>
            Family Manager can gate its own export and print controls, but
            cannot prevent operating-system screenshots or printing started
            outside the app.
          </p>
        </section>
      </div>
    </CalendarDialog>
  );
}

export { CalendarRequestDialog } from "./CalendarRequestDialog";
export { CalendarDisplayDialog } from "./CalendarDisplayDialog";
