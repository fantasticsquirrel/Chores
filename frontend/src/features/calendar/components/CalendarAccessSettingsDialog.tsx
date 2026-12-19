import type { CalendarReminderPreferences } from "@family-manager/family-api";
import type { ReactElement } from "react";

import { CalendarDialog } from "./CalendarDialog";
import { CalendarReminderPreferencesSection } from "./CalendarReminderPreferencesSection";

type Props = {
  weekStart: "SU" | "MO";
  timeFormat: "12h" | "24h";
  preferences: CalendarReminderPreferences | null;
  busy: boolean;
  onClose: () => void;
  onWeekStartChange: (value: "SU" | "MO") => void;
  onTimeFormatChange: (value: "12h" | "24h") => void;
  onPreferenceChange: (changes: Partial<CalendarReminderPreferences>) => void;
  onSavePreferences: () => void;
  onSetBrowserPush: (enabled: boolean) => void;
};

export function CalendarAccessSettingsDialog(props: Props): ReactElement {
  return (
    <CalendarDialog
      title="Calendar settings"
      eyebrow="Display & reminders"
      onClose={props.onClose}
    >
      <div className="calendar-form-stack">
        <label className="calendar-field">
          Week starts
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
          Time format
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
        {props.preferences ? (
          <CalendarReminderPreferencesSection
            preferences={props.preferences}
            busy={props.busy}
            onPreferenceChange={props.onPreferenceChange}
            onSavePreferences={props.onSavePreferences}
            onSetBrowserPush={props.onSetBrowserPush}
          />
        ) : (
          <p role="status">Reminder preferences are unavailable.</p>
        )}
      </div>
    </CalendarDialog>
  );
}
