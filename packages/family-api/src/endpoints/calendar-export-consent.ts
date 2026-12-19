import type { RequestOptions } from "../client-core";
import type {
  CalendarExportConsentMutation,
  CalendarExportConsentResponse,
  UpdateCalendarExportConsentRequest,
} from "../models/calendar-export-consent";
import { FamilyCalendarSourceOptionsApiEndpoints } from "./calendar-source-options";

const consentMemberId = (value: string): string => encodeURIComponent(value);

/** Shared transport for explicit child Calendar file-export consent. */
export abstract class FamilyCalendarExportConsentApiEndpoints extends FamilyCalendarSourceOptionsApiEndpoints {
  async calendarExportConsent(
    options?: RequestOptions,
  ): Promise<CalendarExportConsentResponse> {
    return this.get<CalendarExportConsentResponse>(
      "/calendar/export-consent",
      undefined,
      options,
    );
  }

  async calendarExportConsentUpdate(
    memberId: string,
    request: UpdateCalendarExportConsentRequest,
    options?: RequestOptions,
  ): Promise<CalendarExportConsentMutation> {
    return this.put<
      CalendarExportConsentMutation,
      UpdateCalendarExportConsentRequest
    >(
      `/calendar/export-consent/${consentMemberId(memberId)}`,
      request,
      options,
    );
  }
}
