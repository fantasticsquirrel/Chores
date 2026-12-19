import type { ReactElement } from "react";

import {
  occurrenceSegmentLabel,
  layerItemsForDate,
  occurrencesForDate,
} from "../lib/calendarBoard";
import {
  addCalendarDays,
  buildCalendarMonth,
  formatCalendarDay,
} from "../lib/calendarDate";
import type { CalendarBoardProps } from "./calendarBoardTypes";

export function CalendarMonthBoard(props: CalendarBoardProps): ReactElement {
  const cells = buildCalendarMonth(props.anchor, props.weekStart);
  const monthLabel = formatCalendarDay(props.anchor, {
    month: "long",
    year: "numeric",
  });
  const weekdayStart = props.weekStart === "SU" ? "2026-11-01" : "2026-11-02";
  const weekdays = Array.from({ length: 7 }, (_, index) =>
    formatCalendarDay(addCalendarDays(weekdayStart, index), {
      weekday: "short",
    }),
  );
  const selectedOccurrences = occurrencesForDate(
    props.occurrences,
    props.anchor,
  );
  const selectedLayers = layerItemsForDate(props.layerItems, props.anchor);
  const selectedLabel = formatCalendarDay(props.anchor, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return (
    <section className="calendar-panel calendar-month-wrap">
      <div className="calendar-month" role="grid" aria-label={monthLabel}>
        {weekdays.map((day) => (
          <div
            className="calendar-month__weekday"
            role="columnheader"
            key={day}
          >
            {day}
          </div>
        ))}
        {cells.map(({ date, inMonth }) => {
          const occurrences = occurrencesForDate(props.occurrences, date);
          const layers = layerItemsForDate(props.layerItems, date);
          const items = [
            ...occurrences.map((occurrence) => ({
              title: occurrence.title,
              continuation: date > occurrence.display_start_date,
            })),
            ...layers.map(({ title }) => ({ title, continuation: false })),
          ];
          return (
            <button
              type="button"
              role="gridcell"
              className={`calendar-month__day${inMonth ? "" : " is-outside"}${date === props.today ? " is-today" : ""}`}
              key={date}
              aria-label={`${formatCalendarDay(date, { weekday: "long", month: "long", day: "numeric" })}, ${items.length} ${items.length === 1 ? "plan" : "plans"}`}
              onClick={() => props.onSelectDate(date)}
            >
              <span className="calendar-month__number">
                {Number(date.slice(8))}
              </span>
              {items.slice(0, 3).map((item, index) => (
                <span
                  className={`calendar-month__event${item.continuation ? " is-continuation" : ""}`}
                  key={`${item.title}:${index}`}
                >
                  {item.title}
                </span>
              ))}
              {items.length > 3 ? (
                <span className="calendar-month__more">
                  +{items.length - 3} more
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {selectedOccurrences.length > 0 || selectedLayers.length > 0 ? (
        <section
          className="calendar-month-preview"
          aria-label={`Plans for ${selectedLabel}`}
        >
          <h2>{selectedLabel}</h2>
          <div>
            {selectedOccurrences.map((occurrence) => (
              <article
                key={`${occurrence.event_id}:${occurrence.original_occurrence_key}`}
              >
                <span>
                  {occurrenceSegmentLabel(
                    occurrence,
                    props.anchor,
                    props.timeFormat,
                  )}
                </span>
                <strong>{occurrence.title}</strong>
              </article>
            ))}
            {selectedLayers.map((item) => (
              <article key={`${item.layer}:${item.id}`}>
                <span>{item.layer}</span>
                <strong>{item.title}</strong>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </section>
  );
}
