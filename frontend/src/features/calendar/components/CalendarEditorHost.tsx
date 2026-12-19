import type { ReactElement } from "react";
import type {
  AvailabilityInput,
  EventWrite,
  RecurrenceRule,
} from "@family-manager/family-api";

import { apiClient } from "../../../api";
import {
  CalendarEventEditor,
  type CalendarEditorContext,
  type CalendarEventEditorProps,
} from "../editor";
import type { CalendarEditorState } from "../lib/calendarPageTypes";

type Props = {
  context: CalendarEditorContext;
  editor: CalendarEditorState;
  busy: boolean;
  writeLocked: boolean;
  serverError: string | null;
  onDismiss: () => void;
  onSubmit: CalendarEventEditorProps["onSubmit"];
  onDelete: CalendarEventEditorProps["onDelete"];
};

export function CalendarEditorHost(props: Props): ReactElement {
  return (
    <CalendarEventEditor
      open
      context={props.context}
      busy={props.busy}
      write_locked={props.writeLocked}
      server_error={props.serverError}
      onDismiss={props.onDismiss}
      onSubmit={props.onSubmit}
      onDelete={props.editor.event ? props.onDelete : undefined}
      onCheckAvailability={(input: AvailabilityInput) =>
        apiClient.calendarAvailability(input)
      }
      onPreviewRecurrence={(input: {
        time: EventWrite["time"];
        recurrence: RecurrenceRule;
        timezone: string;
        count?: number;
      }) => apiClient.calendarRecurrencePreview(input)}
      onPreviewRecurrenceImpact={
        props.context.event
          ? (input) =>
              apiClient.calendarRecurrenceImpact(props.context.event!.id, {
                ...input,
                changes: input.changes,
              })
          : undefined
      }
    />
  );
}
