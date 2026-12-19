import type { CalendarRecurrenceImpactResponse } from "@family-manager/family-api";
import { useEffect, useRef, useState } from "react";

import { calendarRequestRecurrenceTarget } from "../lib/calendarPageHelpers";
import type {
  CalendarEditorContext,
  CalendarEventChanges,
  CalendarEventEditorProps,
} from "./types";

type State = {
  value: CalendarRecurrenceImpactResponse | null;
  loading: boolean;
  error: string | null;
};

export function useEditorRecurrenceImpact(input: {
  context: CalendarEditorContext;
  changes: CalendarEventChanges | undefined;
  editScope: "occurrence" | "following" | "series" | "";
  locked: boolean;
  preview: CalendarEventEditorProps["onPreviewRecurrenceImpact"];
}): State {
  const [state, setState] = useState<State>({
    value: null,
    loading: false,
    error: null,
  });
  const sequence = useRef(0);
  const target = input.context.event
    ? calendarRequestRecurrenceTarget(
        input.context.event,
        input.context.occurrence,
        input.editScope || undefined,
      )
    : {};
  const signature =
    input.context.mode === "edit" &&
    input.context.event?.recurrence &&
    input.preview &&
    input.changes &&
    Object.keys(input.changes).length > 0 &&
    target.recurrence_scope
      ? JSON.stringify({
          expected_version: input.context.event.version,
          edit_scope: target.recurrence_scope,
          original_occurrence_key: target.original_occurrence_key,
          changes: input.changes,
        })
      : "";

  useEffect(() => {
    if (input.locked || !signature || !input.preview) {
      sequence.current += 1;
      setState({ value: null, loading: false, error: null });
      return;
    }
    const call = ++sequence.current;
    const payload = JSON.parse(signature) as Parameters<
      NonNullable<CalendarEventEditorProps["onPreviewRecurrenceImpact"]>
    >[0];
    const timer = window.setTimeout(() => {
      setState({ value: null, loading: true, error: null });
      void input.preview!(payload)
        .then((value) => {
          if (sequence.current === call)
            setState({ value, loading: false, error: null });
        })
        .catch((error: unknown) => {
          if (sequence.current === call)
            setState({
              value: null,
              loading: false,
              error:
                error instanceof Error
                  ? error.message
                  : "Could not preview recurrence impact.",
            });
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [input.locked, input.preview, signature]);

  return state;
}
