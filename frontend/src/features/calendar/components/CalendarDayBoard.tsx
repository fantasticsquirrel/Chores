import { useState, type ReactElement } from "react";

import { layerItemsForDate, occurrencesForDate } from "../lib/calendarBoard";
import { EventCard, LayerCard } from "./CalendarBoardItems";
import { CalendarPeopleComparison } from "./CalendarPeopleComparison";
import { CalendarTimeline } from "./CalendarTimeline";
import type { CalendarBoardProps } from "./calendarBoardTypes";

export function CalendarDayBoard(props: CalendarBoardProps): ReactElement {
  const [tasksOpen, setTasksOpen] = useState(true);
  const [compareOpen, setCompareOpen] = useState(false);
  const occurrences = occurrencesForDate(props.occurrences, props.anchor);
  const allDay = occurrences.filter(({ all_day }) => all_day);
  const timed = occurrences.filter(({ all_day }) => !all_day);
  const dayLayers = layerItemsForDate(props.layerItems, props.anchor);
  const layers = dayLayers.filter((item) => item.layer !== "chores");
  const tasks = dayLayers.filter((item) => item.layer === "chores");
  const empty =
    occurrences.length === 0 && layers.length === 0 && tasks.length === 0;
  return (
    <section
      className="calendar-panel calendar-day-view"
      aria-label="Calendar day"
    >
      {empty ? (
        <div className="calendar-empty-state">
          <h2>No plans</h2>
          <p>There is nothing scheduled for this day.</p>
          <button
            type="button"
            className="calendar-text-button"
            onClick={() => props.onSelectDate(props.anchor)}
          >
            Add a plan
          </button>
        </div>
      ) : (
        <>
          <div className="calendar-board-actions">
            <button
              type="button"
              aria-expanded={compareOpen}
              onClick={() => setCompareOpen((open) => !open)}
            >
              Compare people
            </button>
          </div>
          {compareOpen ? (
            <CalendarPeopleComparison occurrences={occurrences} props={props} />
          ) : null}
          {allDay.length > 0 || layers.length > 0 ? (
            <section className="calendar-all-day" aria-label="All-day plans">
              <h2>All day</h2>
              <div className="calendar-day-events">
                {allDay.map((occurrence) => (
                  <EventCard
                    key={`${occurrence.event_id}:${occurrence.original_occurrence_key}`}
                    occurrence={occurrence}
                    date={props.anchor}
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
            </section>
          ) : null}
          {timed.length > 0 ? (
            <CalendarTimeline
              date={props.anchor}
              occurrences={timed}
              props={props}
            />
          ) : null}
          {tasks.length > 0 ? (
            <section className="calendar-tasks" role="group" aria-label="Tasks">
              <button
                type="button"
                aria-expanded={tasksOpen}
                onClick={() => setTasksOpen((open) => !open)}
              >
                Tasks <span>{tasks.length}</span>
              </button>
              {tasksOpen ? (
                <div className="calendar-day-events">
                  {tasks.map((item) => (
                    <LayerCard
                      key={item.id}
                      item={item}
                      members={props.members}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </section>
  );
}
