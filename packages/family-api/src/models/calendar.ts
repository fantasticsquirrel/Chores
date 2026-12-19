export type * from "./calendar-coordination";
export type * from "./calendar-core";
export type * from "./calendar-display";
export type * from "./calendar-export-consent";
export * from "./calendar-import-review";
export type * from "./calendar-planning";
export type * from "./calendar-templates";
export type * from "./calendar-trash";

import type {
  CalendarRecurrenceRule,
  CalendarReminderRule,
  CalendarResourceReservation,
  CalendarSourceLink,
  CalendarWeekday,
  EventParticipationRole,
  EventTransportLeg,
  RecurrenceEditScope,
} from "./calendar-core";
import type {
  CalendarAvailabilityConflict,
  CalendarAvailabilityRequest,
  CalendarAvailabilityResponse,
  CalendarMutationOptions,
} from "./calendar-planning";

// Concise aliases used by both Calendar editors and route integrations.
export type Weekday = CalendarWeekday;
export type RecurrenceRule = CalendarRecurrenceRule;
export type EditScope = RecurrenceEditScope;
export type ParticipationRole = EventParticipationRole;
export type ReminderRule = CalendarReminderRule;
export type ResourceReservation = CalendarResourceReservation;
export type SourceLink = CalendarSourceLink;
export type TransportLeg = EventTransportLeg;
export type AvailabilityInput = CalendarAvailabilityRequest;
export type AvailabilityResponse = CalendarAvailabilityResponse;
export type Conflict = CalendarAvailabilityConflict;
export type MutationOptions = CalendarMutationOptions;
