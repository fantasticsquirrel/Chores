import { useState, type ReactElement } from "react";

import { layerItemsForDate, occurrencesForDate } from "../lib/calendarBoard";
import {
  addCalendarDays,
  formatCalendarDay,
  startOfCalendarWeek,
} from "../lib/calendarDate";
import { EventCard, LayerCard } from "./CalendarBoardItems";
import { CalendarPeopleComparison } from "./CalendarPeopleComparison";
import { CalendarTimeline } from "./CalendarTimeline";
import type { CalendarBoardProps } from "./calendarBoardTypes";

function CompactWeek({
  props,
  dates,
  onSelectDay,
}: {
  props: CalendarBoardProps;
  dates: string[];
  onSelectDay: (date: string) => void;
}): ReactElement {
  return (
    <div className="calendar-week-compact">
      <div className="calendar-week-head">
        <span>{formatCalendarDay(dates[0], { month: "long" })}</span>
        <span>Schedule & records</span>
      </div>
      {dates.map((date) => {
        const occurrences = occurrencesForDate(props.occurrences, date);
        const layers = layerItemsForDate(props.layerItems, date);
        return (
          <div
            className={`calendar-week-row${date === props.today ? " is-today" : ""}`}
            key={date}
          >
            <button
              type="button"
              className="calendar-day-label"
              aria-label={`${formatCalendarDay(date, { weekday: "long" })} ${Number(date.slice(8))}`}
              onClick={() => onSelectDay(date)}
            >
              <span className="calendar-day-label__number">
                {Number(date.slice(8))}
              </span>
              <span className="calendar-day-label__name">
                {formatCalendarDay(date, { weekday: "short" })}
              </span>
            </button>
            <div className="calendar-day-events">
              {occurrences.length === 0 && layers.length === 0 ? (
                <span className="calendar-empty-day">No plans</span>
              ) : null}
              {occurrences.map((occurrence) => (
                <EventCard
                  key={`${occurrence.event_id}:${occurrence.original_occurrence_key}`}
                  occurrence={occurrence}
                  date={date}
                  members={props.members}
                  timeFormat={props.timeFormat}
                  onSelect={() => props.onSelectOccurrence(occurrence)}
                />
              ))}
              {layers.map((item) => (
                <LayerCard
                  key={`${item.layer}:${item.id}`}
                  item={item}
                  members={props.members}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TimetableWeek({
  props,
  dates,
  onSelectDay,
}: {
  props: CalendarBoardProps;
  dates: string[];
  onSelectDay: (date: string) => void;
}): ReactElement {
  return (
    <div
      className="calendar-week-timetable"
      role="region"
      aria-label="Week timetable"
    >
      {dates.map((date) => {
        const occurrences = occurrencesForDate(props.occurrences, date);
        const allDay = occurrences.filter(({ all_day }) => all_day);
        const layers = layerItemsForDate(props.layerItems, date);
        return (
          <section
            className={date === props.today ? "is-today" : ""}
            key={date}
          >
            <button
              type="button"
              className="calendar-week-timetable__day"
              aria-label={`${formatCalendarDay(date, { weekday: "long" })} ${Number(date.slice(8))}`}
              onClick={() => onSelectDay(date)}
            >
              <span>{formatCalendarDay(date, { weekday: "short" })}</span>
              <strong>{Number(date.slice(8))}</strong>
            </button>
            <div className="calendar-week-timetable__all-day">
              {allDay.map((occurrence) => (
                <EventCard
                  key={`${occurrence.event_id}:${occurrence.original_occurrence_key}`}
                  occurrence={occurrence}
                  date={date}
                  members={props.members}
                  timeFormat={props.timeFormat}
                  onSelect={() => props.onSelectOccurrence(occurrence)}
                />
              ))}
              {layers.map((item) => (
                <LayerCard
                  key={`${item.layer}:${item.id}`}
                  item={item}
                  members={props.members}
                />
              ))}
            </div>
            <CalendarTimeline
              compact
              date={date}
              occurrences={occurrences}
              props={props}
            />
          </section>
        );
      })}
    </div>
  );
}

export function CalendarWeekBoard(props: CalendarBoardProps): ReactElement {
  const [layout, setLayout] = useState<"compact" | "timetable">("compact");
  const [selectedDate, setSelectedDate] = useState(props.anchor);
  const [compareOpen, setCompareOpen] = useState(false);
  const start = startOfCalendarWeek(props.anchor, props.weekStart);
  const dates = Array.from({ length: 7 }, (_, index) =>
    addCalendarDays(start, index),
  );
  function selectDay(date: string): void {
    props.onSelectDate(date);
  }
  const selectedOccurrences = occurrencesForDate(
    props.occurrences,
    selectedDate,
  );
  return (
    <section
      className="calendar-panel calendar-week-board"
      aria-label="Calendar week"
    >
      <div className="calendar-board-actions" aria-label="Week layout">
        <div className="calendar-segmented-control">
          <button
            type="button"
            aria-pressed={layout === "compact"}
            onClick={() => setLayout("compact")}
          >
            Agenda
          </button>
          <button
            type="button"
            aria-pressed={layout === "timetable"}
            onClick={() => setLayout("timetable")}
          >
            Timetable
          </button>
        </div>
        <button
          type="button"
          aria-expanded={compareOpen}
          onClick={() => setCompareOpen((open) => !open)}
        >
          Compare people
        </button>
      </div>
      {compareOpen ? (
        <>
          <label className="calendar-compare-date">
            Compare day
            <select
              value={selectedDate}
              onChange={(event) => setSelectedDate(event.target.value)}
            >
              {dates.map((date) => (
                <option key={date} value={date}>
                  {formatCalendarDay(date, {
                    weekday: "long",
                    month: "short",
                    day: "numeric",
                  })}
                </option>
              ))}
            </select>
          </label>
          <CalendarPeopleComparison
            occurrences={selectedOccurrences}
            props={props}
          />
        </>
      ) : null}
      {layout === "compact" ? (
        <CompactWeek props={props} dates={dates} onSelectDay={selectDay} />
      ) : (
        <TimetableWeek props={props} dates={dates} onSelectDay={selectDay} />
      )}
    </section>
  );
}
