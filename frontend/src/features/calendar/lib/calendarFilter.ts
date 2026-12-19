import type {
  CalendarFilter,
  CalendarMember,
  CalendarRangeRequest,
} from "@family-manager/family-api";

export const DEFAULT_CALENDAR_FILTER: CalendarFilter = {
  member_ids: [],
  member_match: "any",
  include_visible_to: false,
  layers: ["events"],
  scopes: [],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
};

export function buildRangeQuery(
  start: string,
  end: string,
  timezone: string,
  filter: CalendarFilter,
): CalendarRangeRequest {
  return { start, end, timezone, filter };
}

export function countActiveCalendarFilters(filter: CalendarFilter): number {
  let count = filter.member_ids.length > 0 ? 1 : 0;
  if (filter.member_match !== "any") count += 1;
  if (filter.include_visible_to) count += 1;
  if (filter.layers.length !== 1 || filter.layers[0] !== "events") count += 1;
  if (filter.scopes.length > 0) count += 1;
  if (filter.tags.length > 0) count += 1;
  if (filter.statuses.length > 0) count += 1;
  if (filter.busy_modes.length > 0) count += 1;
  if (filter.conflict !== undefined) count += 1;
  if (filter.location_query) count += 1;
  if (filter.homeschool_only) count += 1;
  if (filter.show_completed_chores) count += 1;
  return count;
}

export function reconcileCalendarFilterMembers(
  filter: CalendarFilter,
  members: CalendarMember[],
): {
  filter: CalendarFilter;
  missing_member_ids: string[];
  intentionally_empty: boolean;
} {
  const allowed = new Set(members.map(({ id }) => id));
  const missing_member_ids = filter.member_ids.filter((id) => !allowed.has(id));
  return {
    filter,
    missing_member_ids,
    intentionally_empty: missing_member_ids.length > 0,
  };
}
