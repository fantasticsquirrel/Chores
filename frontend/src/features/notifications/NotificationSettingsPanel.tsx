import type { NotificationSettings } from "../../api";
import type { ReactElement } from "react";

import { Button, FormField, InlineNotice, TextInput } from "../../ui";

type Props = {
  settings: NotificationSettings;
  settingsError: string | null;
  pushStatus: string | null;
  loading: boolean;
  ready: boolean;
  saving: boolean;
  dirty: boolean;
  pushRegistered: boolean;
  onChange: (settings: NotificationSettings) => void;
  onRetry: () => void;
  onSave: () => void;
  onEnablePush: () => void;
  onDisablePush: () => void;
};

export function NotificationSettingsPanel(props: Props): ReactElement {
  const { settings } = props;
  return (
    <section className="settings-panel">
      {props.settingsError ? (
        <InlineNotice variant="error">{props.settingsError}</InlineNotice>
      ) : null}
      {props.pushStatus ? (
        <InlineNotice variant="success">{props.pushStatus}</InlineNotice>
      ) : null}
      {props.loading ? <p role="status">Loading reminder settings...</p> : null}
      {!props.ready && !props.loading ? (
        <Button onClick={props.onRetry}>Retry reminder settings</Button>
      ) : null}
      {props.dirty ? <p role="status">Unsaved reminder changes</p> : null}
      <fieldset
        disabled={!props.ready || props.loading || props.saving}
        className="notification-settings-form"
      >
        <h2>Chore reminder settings</h2>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.in_app_enabled}
            onChange={(event) =>
              props.onChange({
                ...settings,
                in_app_enabled: event.target.checked,
              })
            }
          />
          In-app notifications
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.daily_digest_enabled}
            onChange={(event) =>
              props.onChange({
                ...settings,
                daily_digest_enabled: event.target.checked,
              })
            }
          />
          Daily chore digest
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.due_soon_enabled}
            onChange={(event) =>
              props.onChange({
                ...settings,
                due_soon_enabled: event.target.checked,
              })
            }
          />
          Upcoming chore reminders
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.approval_notifications_enabled}
            onChange={(event) =>
              props.onChange({
                ...settings,
                approval_notifications_enabled: event.target.checked,
              })
            }
          />
          Submission and approval alerts
        </label>
        <FormField label="Daily digest time">
          <TextInput
            id="daily-digest-time"
            type="time"
            value={settings.daily_digest_time}
            onChange={(event) =>
              props.onChange({
                ...settings,
                daily_digest_time: event.target.value,
              })
            }
          />
        </FormField>
        <FormField label="Due soon hours">
          <TextInput
            id="due-soon-hours"
            type="number"
            min={1}
            max={168}
            value={settings.due_soon_hours}
            onChange={(event) =>
              props.onChange({
                ...settings,
                due_soon_hours: Number(event.target.value),
              })
            }
          />
        </FormField>
        <FormField label="Quiet hours start">
          <TextInput
            id="quiet-hours-start"
            type="time"
            value={settings.quiet_hours_start}
            onChange={(event) =>
              props.onChange({
                ...settings,
                quiet_hours_start: event.target.value,
              })
            }
          />
        </FormField>
        <FormField label="Quiet hours end">
          <TextInput
            id="quiet-hours-end"
            type="time"
            value={settings.quiet_hours_end}
            onChange={(event) =>
              props.onChange({
                ...settings,
                quiet_hours_end: event.target.value,
              })
            }
          />
        </FormField>
        <div className="button-row">
          <Button type="button" onClick={props.onSave} disabled={props.saving}>
            {props.saving ? "Saving..." : "Save reminder settings"}
          </Button>
          {props.pushRegistered ? (
            <Button type="button" onClick={props.onDisablePush}>
              Disable app push notifications
            </Button>
          ) : (
            <Button type="button" onClick={props.onEnablePush}>
              Enable app push notifications
            </Button>
          )}
        </div>
      </fieldset>
    </section>
  );
}
