import type { RequestOptions } from "../client-core";
import type { CalendarMutation } from "../models/calendar-core";
import { FamilyCalendarExportConsentApiEndpoints } from "./calendar-export-consent";

export type CalendarChildReminderRuleTime = {
  id?: string;
  kind: "at_start" | "offset" | "local_time" | "time_to_leave";
  amount?: number;
  unit?: "minutes" | "hours" | "days" | "weeks";
  local_time?: string;
};

export type CalendarChildReminderDefaults = {
  member_id: string;
  display_name: string;
  version: number;
  default_timed_rules: CalendarChildReminderRuleTime[];
  default_all_day_rules: CalendarChildReminderRuleTime[];
  timed_opted_out: boolean;
  all_day_opted_out: boolean;
};

export type CalendarChildReminderDefaultChanges = {
  default_timed_rules?: CalendarChildReminderRuleTime[];
  default_all_day_rules?: CalendarChildReminderRuleTime[];
};

export type UpdateCalendarChildReminderDefaultsRequest = {
  operation_id: string;
  expected_version: number;
  changes: CalendarChildReminderDefaultChanges;
};

const memberId = (value: string): string => encodeURIComponent(value);

/** Times-only transport for a managing parent supervising a child's defaults. */
export abstract class FamilyCalendarChildRemindersApiEndpoints extends FamilyCalendarExportConsentApiEndpoints {
  async calendarChildReminderDefaults(
    opaqueMemberId: string,
    options?: RequestOptions,
  ): Promise<{ defaults: CalendarChildReminderDefaults }> {
    return this.get<{ defaults: CalendarChildReminderDefaults }>(
      `/calendar/members/${memberId(opaqueMemberId)}/reminder-defaults`,
      undefined,
      options,
    );
  }

  async calendarChildReminderDefaultsUpdate(
    opaqueMemberId: string,
    request: UpdateCalendarChildReminderDefaultsRequest,
    options?: RequestOptions,
  ): Promise<CalendarMutation<CalendarChildReminderDefaults>> {
    return this.patch<
      CalendarMutation<CalendarChildReminderDefaults>,
      UpdateCalendarChildReminderDefaultsRequest
    >(
      `/calendar/members/${memberId(opaqueMemberId)}/reminder-defaults`,
      request,
      options,
    );
  }
}
