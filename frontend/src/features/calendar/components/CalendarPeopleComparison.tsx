import type { CalendarOccurrence } from "@family-manager/family-api";
import type { ReactElement } from "react";

import { calendarOccurrenceMemberNames } from "../lib/calendarBoard";
import type { CalendarBoardProps } from "./calendarBoardTypes";

export function CalendarPeopleComparison({
  occurrences,
  props,
}: {
  occurrences: CalendarOccurrence[];
  props: CalendarBoardProps;
}): ReactElement {
  const visibleMembers = props.members.filter(({ can_view }) => can_view);
  return (
    <section className="calendar-people-compare" aria-label="People comparison">
      <div className="calendar-people-compare__head">
        <span>Plan</span>
        {visibleMembers.map((member) => (
          <span key={member.id}>
            {member.is_self ? "Me" : member.display_name}
          </span>
        ))}
      </div>
      {occurrences.map((occurrence) => {
        const involved = new Set([
          ...occurrence.participant_member_ids,
          ...occurrence.driver_member_ids,
        ]);
        return (
          <div
            className="calendar-people-compare__row"
            key={`${occurrence.event_id}:${occurrence.original_occurrence_key}`}
          >
            <span>
              <strong>{occurrence.title}</strong>
              <small>
                {calendarOccurrenceMemberNames(occurrence, props.members)}
              </small>
            </span>
            {visibleMembers.map((member) => (
              <span
                key={member.id}
                aria-label={`${member.display_name}: ${involved.has(member.id) || occurrence.scope === "family" ? "in this plan" : "not in this plan"}`}
              >
                {involved.has(member.id) || occurrence.scope === "family"
                  ? "●"
                  : "—"}
              </span>
            ))}
          </div>
        );
      })}
    </section>
  );
}
