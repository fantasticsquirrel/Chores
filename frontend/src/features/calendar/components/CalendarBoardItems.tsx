import type {
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";
import type { CSSProperties, ReactElement } from "react";
import { Link, useLocation } from "react-router-dom";

import { attendanceTargetFromHref } from "../../homeschool/lib/attendanceNavigation";
import {
  calendarOccurrenceMemberNames,
  occurrenceSegmentLabel,
} from "../lib/calendarBoard";

export function EventCard({
  occurrence,
  date,
  members,
  timeFormat,
  onSelect,
  className = "",
  style,
}: {
  occurrence: CalendarOccurrence;
  date: string;
  members: CalendarMember[];
  timeFormat: "12h" | "24h";
  onSelect: () => void;
  className?: string;
  style?: CSSProperties;
}): ReactElement {
  const layers = occurrence.source_kinds.filter((kind) => kind !== "event");
  const time = occurrenceSegmentLabel(occurrence, date, timeFormat);
  const classes = [
    "calendar-event",
    `calendar-event--${occurrence.scope}`,
    occurrence.status === "cancelled" ? "calendar-event--cancelled" : "",
    occurrence.has_conflict ? "calendar-event--conflict" : "",
    date > occurrence.display_start_date ? "is-continuation" : "is-start",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      type="button"
      className={classes}
      style={
        {
          "--calendar-event-color": occurrence.color ?? "var(--accent-cyan)",
          ...style,
        } as CSSProperties
      }
      onClick={onSelect}
      aria-label={`Open ${occurrence.title}, ${time}, ${calendarOccurrenceMemberNames(occurrence, members)}`}
    >
      <span className="calendar-event__time">{time}</span>
      <strong className="calendar-event__title">{occurrence.title}</strong>
      <span className="calendar-event__people">
        {calendarOccurrenceMemberNames(occurrence, members)}
        {occurrence.tags.length > 0 ? ` · ${occurrence.tags.join(", ")}` : ""}
        {layers.length > 0 ? ` · ${layers.join(", ")}` : ""}
      </span>
      {occurrence.has_conflict ? (
        <span className="calendar-event__flag">Conflict</span>
      ) : null}
    </button>
  );
}

export function LayerCard({
  item,
  members,
}: {
  item: CalendarLayerItem;
  members: CalendarMember[];
}): ReactElement {
  const location = useLocation();
  const people = members
    .filter(({ id }) => item.member_ids.includes(id))
    .map(({ display_name }) => display_name)
    .join(", ");
  const body = (
    <>
      <span className="calendar-event__time">
        {item.layer === "attendance"
          ? "Attendance record"
          : item.layer === "chores"
            ? "Task"
            : "Birthday"}
      </span>
      <strong className="calendar-event__title">{item.title}</strong>
      <span className="calendar-event__people">
        {[people, item.status].filter(Boolean).join(" · ")}
      </span>
    </>
  );
  const safeTarget =
    item.layer === "attendance"
      ? attendanceTargetFromHref({
          href: item.href,
          date: item.date,
          returnTo: `${location.pathname}${location.search}`,
        })
      : item.href?.startsWith("/") && !item.href.startsWith("//")
        ? item.href
        : null;
  const classes = `calendar-event calendar-event--layer calendar-event--${item.layer}`;
  return safeTarget ? (
    <Link className={classes} to={safeTarget}>
      {body}
    </Link>
  ) : (
    <div className={classes}>{body}</div>
  );
}
