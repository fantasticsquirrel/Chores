import { useEffect, useRef, useState, type ReactElement } from "react";

import { ApiClientError, apiClient, type NotificationItem } from "../../api";
import { formatApiError } from "../../lib/errors";
import { Button } from "../../ui";
import {
  calendarReminderFromNotification,
  customSnoozeUntil,
  snoozeUntil,
} from "./calendarInbox";

type PendingAction =
  | {
      kind: "snooze";
      operationId: string;
      until: string;
    }
  | {
      kind: "dismiss";
      operationId: string;
      muteSeries: boolean;
    };

type Props = {
  item: NotificationItem;
  onRefresh: () => Promise<unknown>;
  now?: () => Date;
};

function operationId(): string {
  const suffix =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `calendar-inbox-${suffix}`;
}

function localInputValue(date: Date): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function CalendarReminderActions({
  item,
  onRefresh,
  now = () => new Date(),
}: Props): ReactElement | null {
  const reminder = calendarReminderFromNotification(item, now());
  const active = useRef(true);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [customTime, setCustomTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<PendingAction | null>(null);

  useEffect(
    () => () => {
      active.current = false;
    },
    [],
  );

  if (!reminder || completed) return null;

  async function run(action: PendingAction): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (action.kind === "snooze") {
        await apiClient.calendarReminderSnooze(reminder!.id, {
          operation_id: action.operationId,
          until: action.until,
        });
      } else {
        await apiClient.calendarReminderDismiss(reminder!.id, {
          operation_id: action.operationId,
          mute_series: action.muteSeries,
        });
      }
      if (!active.current) return;
      await onRefresh();
      if (!active.current) return;
      setRetry(null);
      setCompleted(true);
    } catch (actionError: unknown) {
      if (!active.current) return;
      if (
        actionError instanceof ApiClientError &&
        [404, 409].includes(actionError.status)
      ) {
        setRetry(null);
        setError("This reminder is no longer available.");
        await onRefresh().catch(() => undefined);
      } else {
        setRetry(action);
        setError(`Could not update reminder: ${formatApiError(actionError)}`);
      }
    } finally {
      if (active.current) setBusy(false);
    }
  }

  function fixedSnooze(minutes: number): void {
    const until = snoozeUntil(now(), minutes, reminder!.expiresAt);
    if (!until) {
      setError("That snooze would be after this reminder expires.");
      return;
    }
    void run({ kind: "snooze", operationId: operationId(), until });
  }

  function customSnooze(): void {
    const until = customSnoozeUntil(customTime, now(), reminder!.expiresAt);
    if (!until) {
      setError("Choose a future time before this reminder expires.");
      return;
    }
    void run({ kind: "snooze", operationId: operationId(), until });
  }

  const current = now();
  const expiry = new Date(reminder.expiresAt);
  return (
    <div aria-label="Calendar reminder actions">
      {error ? <p role="alert">{error}</p> : null}
      <div className="quick-actions">
        {[5, 10, 30].map((minutes) => (
          <Button
            key={minutes}
            type="button"
            disabled={
              busy || snoozeUntil(current, minutes, reminder.expiresAt) === null
            }
            onClick={() => fixedSnooze(minutes)}
          >
            Snooze {minutes} minutes
          </Button>
        ))}
      </div>
      <label>
        Custom snooze{" "}
        <input
          type="datetime-local"
          value={customTime}
          min={localInputValue(new Date(current.getTime() + 60_000))}
          max={localInputValue(new Date(expiry.getTime() - 60_000))}
          onChange={(event) => setCustomTime(event.target.value)}
        />
      </label>{" "}
      <Button
        type="button"
        disabled={busy || !customTime}
        onClick={customSnooze}
      >
        Set custom snooze
      </Button>
      <div className="quick-actions">
        <Button
          type="button"
          disabled={busy}
          onClick={() =>
            void run({
              kind: "dismiss",
              operationId: operationId(),
              muteSeries: false,
            })
          }
        >
          Dismiss
        </Button>
        {reminder.series ? (
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              void run({
                kind: "dismiss",
                operationId: operationId(),
                muteSeries: true,
              })
            }
          >
            Mute this series
          </Button>
        ) : null}
        {retry ? (
          <Button type="button" disabled={busy} onClick={() => void run(retry)}>
            Retry reminder action
          </Button>
        ) : null}
      </div>
    </div>
  );
}
