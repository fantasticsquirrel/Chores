import type { ReactElement } from "react";

import {
  layerItemsForDate,
  occurrenceSpanLabel,
  uniqueOccurrences,
} from "../lib/calendarBoard";
import { formatCalendarDay } from "../lib/calendarDate";
import { EventCard, LayerCard } from "./CalendarBoardItems";
import type { CalendarBoardProps } from "./calendarBoardTypes";

export function CalendarAgendaBoard(props: CalendarBoardProps): ReactElement {
  const occurrences = uniqueOccurrences(props.occurrences);
  const dates = Array.from(
    new Set([
      ...occurrences.map(({ display_start_date }) =>
        display_start_date < props.anchor ? props.anchor : display_start_date,
      ),
      ...props.layerItems.map(({ date }) => date),
    ]),
  ).sort();
  return (
    <section
      className="calendar-panel calendar-agenda"
      aria-label="Calendar agenda"
    >
      {dates.length === 0 ? (
        <div className="calendar-empty-state">
          <h2>No plans</h2>
          <p>No upcoming plans are in this range.</p>
        </div>
      ) : (
        dates.map((date) => {
          const dateOccurrences = occurrences.filter(
            (occurrence) =>
              (occurrence.display_start_date < props.anchor
                ? props.anchor
                : occurrence.display_start_date) === date,
          );
          const layers = layerItemsForDate(props.layerItems, date);
          return (
            <section className="calendar-agenda-day" key={date}>
              <h2>
                {formatCalendarDay(date, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
              </h2>
              <div className="calendar-day-events">
                {dateOccurrences.map((occurrence) => (
                  <div
                    className="calendar-agenda-item"
                    key={`${occurrence.event_id}:${occurrence.original_occurrence_key}`}
                  >
                    <span>{occurrenceSpanLabel(occurrence)}</span>
                    <EventCard
                      occurrence={occurrence}
                      date={date}
                      members={props.members}
                      timeFormat={props.timeFormat}
                      onSelect={() => props.onSelectOccurrence(occurrence)}
                    />
                  </div>
                ))}
                {layers.map((item) => (
                  <LayerCard
                    key={`${item.layer}:${item.id}`}
                    item={item}
                    members={props.members}
                  />
                ))}
              </div>
            </section>
          );
        })
      )}
    </section>
  );
}
