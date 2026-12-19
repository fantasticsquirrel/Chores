import type { RequestOptions } from "../client-core";
import type {
  CalendarSourceOptionsRequest,
  CalendarSourceOptionsResponse,
} from "../models/calendar-core";
import { FamilyCalendarTemplateApiEndpoints } from "./calendar-templates";

/** Authorized source choices resolved from opaque Calendar member identities. */
export abstract class FamilyCalendarSourceOptionsApiEndpoints extends FamilyCalendarTemplateApiEndpoints {
  async calendarSourceOptions(
    request: CalendarSourceOptionsRequest,
    options?: RequestOptions,
  ): Promise<CalendarSourceOptionsResponse> {
    return this.post<
      CalendarSourceOptionsResponse,
      CalendarSourceOptionsRequest
    >("/calendar/source-options", request, undefined, options);
  }
}
