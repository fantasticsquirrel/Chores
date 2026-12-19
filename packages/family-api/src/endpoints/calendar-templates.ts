import type { RequestOptions } from "../client-core";
import type { CalendarMutation } from "../models/calendar-core";
import type {
  CalendarTemplate,
  CalendarTemplateDeleteResult,
  CreateCalendarTemplateRequest,
  DeleteCalendarTemplateRequest,
} from "../models/calendar-templates";
import { FamilyCalendarDisplayApiEndpoints } from "./calendar-display";

const calendarTemplateId = (value: string): string => encodeURIComponent(value);

/** Shared transport for strictly personal saved Calendar defaults. */
export abstract class FamilyCalendarTemplateApiEndpoints extends FamilyCalendarDisplayApiEndpoints {
  async calendarTemplates(
    options?: RequestOptions,
  ): Promise<{ items: CalendarTemplate[] }> {
    return this.get<{ items: CalendarTemplate[] }>(
      "/calendar/templates",
      undefined,
      options,
    );
  }

  async calendarTemplateCreate(
    request: CreateCalendarTemplateRequest,
    options?: RequestOptions,
  ): Promise<CalendarMutation<CalendarTemplate>> {
    return this.post<
      CalendarMutation<CalendarTemplate>,
      CreateCalendarTemplateRequest
    >("/calendar/templates", request, undefined, options);
  }

  async calendarTemplateDelete(
    templateId: string,
    request: DeleteCalendarTemplateRequest,
    options?: RequestOptions,
  ): Promise<CalendarMutation<CalendarTemplateDeleteResult>> {
    return this.deleteWithBody<
      CalendarMutation<CalendarTemplateDeleteResult>,
      DeleteCalendarTemplateRequest
    >(
      `/calendar/templates/${calendarTemplateId(templateId)}`,
      request,
      options,
    );
  }
}
