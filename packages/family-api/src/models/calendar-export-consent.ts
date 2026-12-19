import type { CalendarId, CalendarMutation } from "./calendar-core";

export type CalendarExportConsentItem = {
  member_id: CalendarId;
  display_name: string;
  allowed: boolean;
  version: number;
};

export type CalendarExportConsentResponse = {
  actor_member_id?: CalendarId;
  can_manage: boolean;
  items: CalendarExportConsentItem[];
};

export type UpdateCalendarExportConsentRequest = {
  operation_id: string;
  expected_version: number;
  enabled: boolean;
};

export type CalendarExportConsentMutation =
  CalendarMutation<CalendarExportConsentItem>;
