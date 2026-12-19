import type {
  CalendarEvent,
  CalendarOccurrence,
} from "@family-manager/family-api";
import { useEffect, useState } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { calendarOccurrenceFromEvent } from "../lib/calendarPageHelpers";

export function useCalendarEventDetail({
  handleAccessLoss,
  membersLoaded,
  searchParams,
}: {
  handleAccessLoss(): void;
  membersLoaded: boolean;
  searchParams: URLSearchParams;
}) {
  const [selectedOccurrence, setSelectedOccurrence] =
    useState<CalendarOccurrence | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const eventId = searchParams.get("event");
  const occurrenceKey = searchParams.get("occurrence");

  useEffect(() => {
    if (!eventId) {
      setSelectedEvent(null);
      setSelectedOccurrence(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    if (!membersLoaded) return;
    const controller = new AbortController();
    let active = true;
    setSelectedEvent(null);
    setSelectedOccurrence((current) =>
      current?.event_id === eventId &&
      current.original_occurrence_key === occurrenceKey
        ? current
        : null,
    );
    setDetailLoading(true);
    setDetailError(null);
    apiClient
      .calendarEvent(eventId, occurrenceKey ?? undefined, {
        signal: controller.signal,
      })
      .then(({ event, occurrence }) => {
        if (!active) return;
        setSelectedEvent(event);
        setSelectedOccurrence(occurrence ?? calendarOccurrenceFromEvent(event));
      })
      .catch((caught: unknown) => {
        if (
          active &&
          caught instanceof ApiClientError &&
          [401, 403].includes(caught.status)
        )
          handleAccessLoss();
        else if (active && (caught as { name?: string }).name !== "AbortError")
          setDetailError(formatApiError(caught));
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [eventId, handleAccessLoss, membersLoaded, occurrenceKey]);

  return {
    selectedOccurrence,
    setSelectedOccurrence,
    selectedEvent,
    setSelectedEvent,
    detailLoading,
    setDetailLoading,
    detailError,
    setDetailError,
  };
}
