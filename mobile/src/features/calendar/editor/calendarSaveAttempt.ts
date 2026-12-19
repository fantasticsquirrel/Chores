import { ApiClientError, apiClient } from "../../../api/client";

export type CalendarSaveAttempt =
  | {
      key: string;
      kind: "create";
      request: Parameters<typeof apiClient.calendarCreate>[0];
    }
  | {
      key: string;
      kind: "update";
      eventId: string;
      request: Parameters<typeof apiClient.calendarUpdate>[1];
    };

export function isAuthoritativeCalendarFailure(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.status < 500 &&
    ![408, 429].includes(error.status)
  );
}
