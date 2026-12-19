import { useEffect, useRef, useState } from "react";

import type { CalendarEditorMode } from "../../features/calendar/editor/CalendarEventEditor";
import type { CalendarNavigationIntent } from "../../features/calendar/lib/calendarScreenNavigation";

function eventIntentKey(intent?: CalendarNavigationIntent | null): string {
  return intent?.eventId
    ? `${intent.eventId}:${intent.originalOccurrenceKey ?? ""}`
    : "";
}

export function useCalendarEditorHost({
  accessRevoked,
  actorKey,
  canManage,
  initialIntent,
}: {
  accessRevoked: boolean;
  actorKey: string;
  canManage: boolean;
  initialIntent?: CalendarNavigationIntent | null;
}) {
  const intentKey = eventIntentKey(initialIntent);
  const handledIntent = useRef(intentKey);
  const previousActor = useRef(actorKey);
  const [editor, setEditor] = useState<CalendarEditorMode | null>(() =>
    canManage && initialIntent?.eventId
      ? {
          kind: "edit",
          eventId: initialIntent.eventId,
          originalOccurrenceKey: initialIntent.originalOccurrenceKey,
        }
      : null,
  );

  useEffect(() => {
    if (previousActor.current === actorKey) return;
    previousActor.current = actorKey;
    handledIntent.current = intentKey;
    setEditor(null);
  }, [actorKey, intentKey]);

  useEffect(() => {
    if (!intentKey || handledIntent.current === intentKey) return;
    handledIntent.current = intentKey;
    if (canManage && !accessRevoked && initialIntent?.eventId)
      setEditor({
        kind: "edit",
        eventId: initialIntent.eventId,
        originalOccurrenceKey: initialIntent.originalOccurrenceKey,
      });
  }, [accessRevoked, canManage, initialIntent, intentKey]);

  useEffect(() => {
    if (canManage && !accessRevoked) return;
    setEditor(null);
  }, [accessRevoked, canManage]);

  return [editor, setEditor] as const;
}
