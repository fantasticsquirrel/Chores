import type { CalendarOccurrence } from "@family-manager/family-api";
import type { CSSProperties, ReactElement } from "react";

import { householdClock, layoutTimedOccurrences } from "../lib/calendarBoard";
import { formatCalendarTime } from "../lib/calendarDate";
import { EventCard } from "./CalendarBoardItems";
import type { CalendarBoardProps } from "./calendarBoardTypes";

const MIN_EVENT_HEIGHT = 44;
const CONFLICT_EVENT_HEIGHT = 58;
const EVENT_GAP = 2;
const SHORT_EVENT_MINUTES = 45;

function minimumEventHeight(
  occurrence: CalendarOccurrence,
  duration: number,
): number {
  return duration <= SHORT_EVENT_MINUTES && occurrence.has_conflict
    ? CONFLICT_EVENT_HEIGHT
    : MIN_EVENT_HEIGHT;
}

export function CalendarTimeline({
  date,
  occurrences,
  props,
  compact = false,
}: {
  date: string;
  occurrences: CalendarOccurrence[];
  props: CalendarBoardProps;
  compact?: boolean;
}): ReactElement {
  const layout = layoutTimedOccurrences(occurrences, date);
  if (layout.length === 0) {
    return <p className="calendar-timeline-empty">No timed plans</p>;
  }
  const clock = householdClock(
    props.now ?? new Date(),
    props.timezone ?? occurrences[0]?.timezone ?? "UTC",
  );
  const includeNow = clock.date === date;
  const firstMinute = Math.min(...layout.map(({ startMinute }) => startMinute));
  const lastMinute = Math.max(...layout.map(({ endMinute }) => endMinute));
  const rangeStart = Math.max(
    0,
    Math.floor(
      Math.min(firstMinute, includeNow ? clock.minute : firstMinute) / 60,
    ) *
      60 -
      60,
  );
  const rangeEnd = Math.min(
    1440,
    Math.max(
      rangeStart + 180,
      Math.ceil(
        Math.max(lastMinute, includeNow ? clock.minute : lastMinute) / 60,
      ) *
        60 +
        60,
    ),
  );
  const now =
    includeNow && clock.minute >= rangeStart && clock.minute <= rangeEnd;
  const scale = Math.max(
    compact ? 0.34 : 0.8,
    ...layout.map(({ occurrence, startMinute, endMinute }) => {
      const duration = endMinute - startMinute;
      return (minimumEventHeight(occurrence, duration) + EVENT_GAP) / duration;
    }),
  );
  const current = layout.find(
    ({ startMinute, endMinute }) =>
      includeNow && startMinute <= clock.minute && clock.minute < endMinute,
  );
  const next = layout.find(
    ({ startMinute }) => includeNow && startMinute > clock.minute,
  );
  return (
    <div
      className={`calendar-timeline${compact ? " is-compact" : ""}`}
      role="region"
      aria-label={compact ? `Timeline for ${date}` : "Day timeline"}
    >
      {!compact && includeNow ? (
        <p className="calendar-now-next" role="status">
          {current
            ? `Now · ${current.occurrence.title}`
            : next
              ? `Next · ${next.occurrence.title} at ${formatCalendarTime(next.occurrence.display_start, props.timeFormat)}`
              : "No more timed plans today"}
        </p>
      ) : null}
      <div
        className="calendar-timeline__canvas"
        style={
          {
            "--calendar-hour-height": `${60 * scale}px`,
            height: Math.max(
              compact ? 180 : 240,
              (rangeEnd - rangeStart) * scale,
            ),
          } as CSSProperties
        }
      >
        {Array.from(
          { length: Math.floor((rangeEnd - rangeStart) / 60) + 1 },
          (_, index) => rangeStart + index * 60,
        ).map((minute) => (
          <span
            className="calendar-timeline__hour"
            key={minute}
            style={{ top: (minute - rangeStart) * scale }}
          >
            {formatCalendarTime(
              `${String(Math.floor(minute / 60)).padStart(2, "0")}:00`,
              props.timeFormat,
            )}
          </span>
        ))}
        {now ? (
          <span
            className="calendar-timeline__now"
            aria-hidden="true"
            style={{ top: (clock.minute - rangeStart) * scale }}
          />
        ) : null}
        {layout.map(
          ({ occurrence, startMinute, endMinute, column, columnCount }) => {
            const duration = endMinute - startMinute;
            const density = [
              duration <= SHORT_EVENT_MINUTES ? "is-short" : "",
              compact ? "is-compact" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <EventCard
                key={`${occurrence.event_id}:${occurrence.original_occurrence_key}`}
                occurrence={occurrence}
                date={date}
                members={props.members}
                timeFormat={props.timeFormat}
                className={`calendar-timeline__event ${density}`}
                style={
                  {
                    "--calendar-start": startMinute - rangeStart,
                    "--calendar-duration": Math.max(
                      30,
                      endMinute - startMinute,
                    ),
                    "--calendar-overlap-index": column,
                    "--calendar-overlap-count": columnCount,
                    top: (startMinute - rangeStart) * scale,
                    height: Math.max(
                      minimumEventHeight(occurrence, duration),
                      duration * scale - EVENT_GAP,
                    ),
                    left: `${(column / columnCount) * 100}%`,
                    width: `calc(${100 / columnCount}% - 0.35rem)`,
                  } as CSSProperties
                }
                onSelect={() => props.onSelectOccurrence(occurrence)}
              />
            );
          },
        )}
      </div>
    </div>
  );
}
