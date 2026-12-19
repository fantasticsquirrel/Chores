import type { BinaryDownload, RequestOptions } from "../client-core";
import {
  calendarFilterBody,
  calendarFilterQuery,
  validateCalendarPageLimit,
  validateCalendarRange,
} from "../calendar-helpers";
import type * as C from "../models/calendar";
import { FamilyCalendarChildRemindersApiEndpoints } from "./calendar-child-reminders";

const calendarId = (value: string): string => encodeURIComponent(value);

/** Shared Calendar endpoints. Authorization and transport policy stay platform/server-owned. */
export abstract class FamilyCalendarApiEndpoints extends FamilyCalendarChildRemindersApiEndpoints {
  async calendarMembers(
    options?: RequestOptions,
  ): Promise<C.CalendarMembersResponse> {
    return this.get<C.CalendarMembersResponse>(
      "/calendar/members",
      undefined,
      options,
    );
  }

  async calendarRange(
    request: C.CalendarRangeRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarRangeResponse> {
    validateCalendarRange(request.start, request.end);
    validateCalendarPageLimit(request.limit);
    const { filter, ...range } = request;
    if (filter.tags.length > 0 || filter.location_query !== undefined) {
      return this.post<C.CalendarRangeResponse, object>(
        "/calendar/range",
        { ...range, ...calendarFilterBody(filter) },
        undefined,
        options,
      );
    }
    return this.get<C.CalendarRangeResponse>(
      "/calendar/range",
      { ...range, ...calendarFilterQuery(filter) },
      options,
    );
  }

  async calendarSearch(
    request: C.CalendarSearchRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarPage<C.CalendarOccurrence>> {
    if (request.start !== undefined && request.end !== undefined) {
      validateCalendarRange(request.start, request.end);
    }
    validateCalendarPageLimit(request.limit);
    const { filter, ...search } = request;
    return this.post<C.CalendarPage<C.CalendarOccurrence>, object>(
      "/calendar/search",
      { ...search, ...calendarFilterBody(filter) },
      undefined,
      options,
    );
  }

  async calendarLayers(
    request: C.CalendarLayersRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarLayersResponse> {
    validateCalendarRange(request.start, request.end);
    validateCalendarPageLimit(request.limit);
    const { layer, layers, member_id, member_ids, ...query } = request;
    return this.get<C.CalendarLayersResponse>(
      "/calendar/layers",
      {
        ...query,
        layer: layer ?? layers,
        member_id: member_id ?? member_ids,
      },
      options,
    );
  }

  async calendarViews(
    options?: RequestOptions,
  ): Promise<{ items: C.SavedCalendarView[] }> {
    return this.get<{ items: C.SavedCalendarView[] }>(
      "/calendar/views",
      undefined,
      options,
    );
  }

  async calendarViewCreate(
    request: C.CreateCalendarViewRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.SavedCalendarView>> {
    return this.post<
      C.CalendarMutation<C.SavedCalendarView>,
      C.CreateCalendarViewRequest
    >("/calendar/views", request, undefined, options);
  }

  async calendarViewUpdate(
    viewId: C.CalendarId,
    request: C.UpdateCalendarViewRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.SavedCalendarView>> {
    return this.patch<
      C.CalendarMutation<C.SavedCalendarView>,
      C.UpdateCalendarViewRequest
    >(`/calendar/views/${calendarId(viewId)}`, request, options);
  }

  async calendarViewDelete(
    viewId: C.CalendarId,
    request: { operation_id: string; expected_version: number },
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<{ id: C.CalendarId }>> {
    return this.deleteWithBody<
      C.CalendarMutation<{ id: C.CalendarId }>,
      typeof request
    >(`/calendar/views/${calendarId(viewId)}`, request, options);
  }

  async calendarEvent(
    eventId: C.CalendarId,
    originalOccurrenceKey?: string,
    options?: RequestOptions,
  ): Promise<{ event: C.CalendarEvent; occurrence?: C.CalendarOccurrence }> {
    return this.get<{
      event: C.CalendarEvent;
      occurrence?: C.CalendarOccurrence;
    }>(
      `/calendar/events/${calendarId(eventId)}`,
      { original_occurrence_key: originalOccurrenceKey },
      options,
    );
  }

  async calendarCreate(
    request: C.CreateCalendarEventRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarEventMutationResult>> {
    return this.post<
      C.CalendarMutation<C.CalendarEventMutationResult>,
      C.CreateCalendarEventRequest
    >("/calendar/events", request, undefined, options);
  }

  async calendarUpdate(
    eventId: C.CalendarId,
    request: C.UpdateCalendarEventRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarEventMutationResult>> {
    return this.patch<
      C.CalendarMutation<C.CalendarEventMutationResult>,
      C.UpdateCalendarEventRequest
    >(`/calendar/events/${calendarId(eventId)}`, request, options);
  }

  async calendarDelete(
    eventId: C.CalendarId,
    request: C.CalendarMutationOptions,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarDeleteResult>> {
    return this.deleteWithBody<
      C.CalendarMutation<C.CalendarDeleteResult>,
      C.CalendarMutationOptions
    >(`/calendar/events/${calendarId(eventId)}`, request, options);
  }

  async calendarTrash(
    request: C.CalendarTrashRequest = {},
    options?: RequestOptions,
  ): Promise<C.CalendarTrashPage> {
    if (
      request.limit !== undefined &&
      (!Number.isInteger(request.limit) ||
        request.limit < 1 ||
        request.limit > 100)
    ) {
      throw new RangeError("Calendar trash limit must be between 1 and 100.");
    }
    return this.get<C.CalendarTrashPage>("/calendar/trash", request, options);
  }

  async calendarCancel(
    eventId: C.CalendarId,
    request: C.CalendarMutationOptions,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarEventMutationResult>> {
    return this.post<
      C.CalendarMutation<C.CalendarEventMutationResult>,
      C.CalendarMutationOptions
    >(
      `/calendar/events/${calendarId(eventId)}/cancel`,
      request,
      undefined,
      options,
    );
  }

  async calendarRestore(
    eventId: C.CalendarId,
    request: C.CalendarMutationOptions,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarEventMutationResult>> {
    return this.post<
      C.CalendarMutation<C.CalendarEventMutationResult>,
      C.CalendarMutationOptions
    >(
      `/calendar/events/${calendarId(eventId)}/restore`,
      request,
      undefined,
      options,
    );
  }

  async calendarDuplicate(
    eventId: C.CalendarId,
    request: C.DuplicateCalendarEventRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarEventMutationResult>> {
    return this.post<
      C.CalendarMutation<C.CalendarEventMutationResult>,
      C.DuplicateCalendarEventRequest
    >(
      `/calendar/events/${calendarId(eventId)}/duplicate`,
      request,
      undefined,
      options,
    );
  }

  async calendarRsvp(
    eventId: C.CalendarId,
    request: C.CalendarRsvpRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarEventMutationResult>> {
    return this.post<
      C.CalendarMutation<C.CalendarEventMutationResult>,
      C.CalendarRsvpRequest
    >(
      `/calendar/events/${calendarId(eventId)}/rsvp`,
      request,
      undefined,
      options,
    );
  }

  async calendarRecurrencePreview(
    request: C.CalendarRecurrencePreviewRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarRecurrencePreviewResponse> {
    return this.post<
      C.CalendarRecurrencePreviewResponse,
      C.CalendarRecurrencePreviewRequest
    >("/calendar/recurrence/preview", request, undefined, options);
  }

  async calendarRecurrenceImpact(
    eventId: C.CalendarId,
    request: C.CalendarRecurrenceImpactRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarRecurrenceImpactResponse> {
    return this.post<
      C.CalendarRecurrenceImpactResponse,
      C.CalendarRecurrenceImpactRequest
    >(
      `/calendar/events/${calendarId(eventId)}/recurrence-impact`,
      request,
      undefined,
      options,
    );
  }

  async calendarAvailability(
    request: C.CalendarAvailabilityRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarAvailabilityResponse> {
    return this.post<
      C.CalendarAvailabilityResponse,
      C.CalendarAvailabilityRequest
    >("/calendar/availability", request, undefined, options);
  }

  async calendarRequests(
    query: {
      state?: C.CalendarRequestState;
      cursor?: C.CalendarCursor;
      limit?: number;
    } = {},
    options?: RequestOptions,
  ): Promise<C.CalendarPage<C.CalendarRequest>> {
    return this.get<C.CalendarPage<C.CalendarRequest>>(
      "/calendar/requests",
      query,
      options,
    );
  }

  async calendarRequest(
    requestId: C.CalendarId,
    options?: RequestOptions,
  ): Promise<{ request: C.CalendarRequest }> {
    return this.get<{ request: C.CalendarRequest }>(
      `/calendar/requests/${calendarId(requestId)}`,
      undefined,
      options,
    );
  }

  async calendarRequestCreate(
    request: C.CreateCalendarRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarRequest>> {
    return this.post<
      C.CalendarMutation<C.CalendarRequest>,
      C.CreateCalendarRequest
    >("/calendar/requests", request, undefined, options);
  }

  async calendarRequestUpdate(
    requestId: C.CalendarId,
    request: C.UpdateCalendarRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarRequest>> {
    return this.patch<
      C.CalendarMutation<C.CalendarRequest>,
      C.UpdateCalendarRequest
    >(`/calendar/requests/${calendarId(requestId)}`, request, options);
  }

  async calendarRequestWithdraw(
    requestId: C.CalendarId,
    request: { operation_id: string; expected_version: number },
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarRequest>> {
    return this.post<C.CalendarMutation<C.CalendarRequest>, typeof request>(
      `/calendar/requests/${calendarId(requestId)}/withdraw`,
      request,
      undefined,
      options,
    );
  }

  async calendarRequestDecision(
    requestId: C.CalendarId,
    request: C.CalendarRequestDecisionRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarRequestDecisionResult>> {
    return this.post<
      C.CalendarMutation<C.CalendarRequestDecisionResult>,
      C.CalendarRequestDecisionRequest
    >(
      `/calendar/requests/${calendarId(requestId)}/decision`,
      request,
      undefined,
      options,
    );
  }

  async calendarResources(
    options?: RequestOptions,
  ): Promise<{ items: C.CalendarResource[] }> {
    return this.get<{ items: C.CalendarResource[] }>(
      "/calendar/resources",
      undefined,
      options,
    );
  }

  async calendarResourceCreate(
    request: C.CreateCalendarResourceRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarResource>> {
    return this.post<
      C.CalendarMutation<C.CalendarResource>,
      C.CreateCalendarResourceRequest
    >("/calendar/resources", request, undefined, options);
  }

  async calendarResourceUpdate(
    resourceId: C.CalendarId,
    request: C.UpdateCalendarResourceRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarResource>> {
    return this.patch<
      C.CalendarMutation<C.CalendarResource>,
      C.UpdateCalendarResourceRequest
    >(`/calendar/resources/${calendarId(resourceId)}`, request, options);
  }

  async calendarResourceDelete(
    resourceId: C.CalendarId,
    request: { operation_id: string; expected_version: number },
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<{ id: C.CalendarId }>> {
    return this.deleteWithBody<
      C.CalendarMutation<{ id: C.CalendarId }>,
      typeof request
    >(`/calendar/resources/${calendarId(resourceId)}`, request, options);
  }

  async calendarReminderPreferences(
    options?: RequestOptions,
  ): Promise<C.CalendarReminderPreferencesResponse> {
    return this.get<C.CalendarReminderPreferencesResponse>(
      "/calendar/reminder-preferences",
      undefined,
      options,
    );
  }

  async calendarReminderPreferencesUpdate(
    request: C.UpdateCalendarReminderPreferencesRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarReminderPreferences>> {
    return this.patch<
      C.CalendarMutation<C.CalendarReminderPreferences>,
      C.UpdateCalendarReminderPreferencesRequest
    >("/calendar/reminder-preferences", request, options);
  }

  async calendarReminderSnooze(
    reminderId: C.CalendarId,
    request: { operation_id: string; until: C.CalendarInstant },
    options?: RequestOptions,
  ): Promise<
    C.CalendarMutation<{ reminder_id: C.CalendarId; until: C.CalendarInstant }>
  > {
    return this.post<
      C.CalendarMutation<{
        reminder_id: C.CalendarId;
        until: C.CalendarInstant;
      }>,
      typeof request
    >(
      `/calendar/reminders/${calendarId(reminderId)}/snooze`,
      request,
      undefined,
      options,
    );
  }

  async calendarReminderDismiss(
    reminderId: C.CalendarId,
    request: { operation_id: string; mute_series: boolean },
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<{ reminder_id: C.CalendarId }>> {
    return this.post<
      C.CalendarMutation<{ reminder_id: C.CalendarId }>,
      typeof request
    >(
      `/calendar/reminders/${calendarId(reminderId)}/dismiss`,
      request,
      undefined,
      options,
    );
  }

  async calendarImportPreview(
    body: FormData,
    options?: RequestOptions,
  ): Promise<{ preview: C.CalendarIcsImportPreview }> {
    return this.postMultipart<{ preview: C.CalendarIcsImportPreview }>(
      "/calendar/imports/preview",
      body,
      options,
    );
  }

  async calendarImportCommit(
    previewId: C.CalendarId,
    request: C.CalendarImportCommitRequest,
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarImportCommitResult>> {
    return this.post<
      C.CalendarMutation<C.CalendarImportCommitResult>,
      C.CalendarImportCommitRequest
    >(
      `/calendar/imports/${calendarId(previewId)}/commit`,
      request,
      undefined,
      options,
    );
  }

  async calendarExport(
    request: C.CalendarExportRequest,
    options?: RequestOptions,
  ): Promise<BinaryDownload> {
    validateCalendarRange(request.start, request.end);
    return this.postBinary("/calendar/exports", request, options);
  }
}
