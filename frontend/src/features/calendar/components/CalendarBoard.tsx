import type { ReactElement } from "react";

import "../calendar.css";
import "../calendar-board.css";
import { CalendarAgendaBoard } from "./CalendarAgendaBoard";
import { CalendarDayBoard } from "./CalendarDayBoard";
import { CalendarMonthBoard } from "./CalendarMonthBoard";
import { CalendarWeekBoard } from "./CalendarWeekBoard";
import type { CalendarBoardProps } from "./calendarBoardTypes";

export type { CalendarBoardProps } from "./calendarBoardTypes";

export function CalendarBoard(props: CalendarBoardProps): ReactElement {
  if (props.loading) {
    return (
      <section
        className="calendar-panel calendar-panel--loading"
        aria-label="Calendar"
        aria-busy="true"
      >
        <p role="status">Loading your calendar…</p>
        {Array.from({ length: 5 }, (_, index) => (
          <span className="calendar-loading-row" key={index} />
        ))}
      </section>
    );
  }
  if (props.mode === "month") return <CalendarMonthBoard {...props} />;
  if (props.mode === "today" || props.mode === "day")
    return <CalendarDayBoard {...props} />;
  if (props.mode === "agenda") return <CalendarAgendaBoard {...props} />;
  return <CalendarWeekBoard {...props} />;
}
