import type {
  CalendarFilter,
  CalendarMember,
} from "@family-manager/family-api/models/calendar";

export function reconcileCalendarFilterMembers(
  filter: CalendarFilter,
  members: CalendarMember[],
): {
  filter: CalendarFilter;
  blocked: boolean;
  missingMemberCount: number;
} {
  const allowed = new Set(members.map(({ id }) => id));
  const missingMemberCount = filter.member_ids.filter(
    (id) => !allowed.has(id),
  ).length;
  return {
    filter,
    blocked: missingMemberCount > 0,
    missingMemberCount,
  };
}
