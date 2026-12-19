import type { ReactElement } from "react";

import type { CalendarPrintDocument } from "../lib/calendarPrint";

export function CalendarPrintCopy({
  document,
}: {
  document: CalendarPrintDocument;
}): ReactElement {
  return (
    <section className="calendar-print-copy" aria-label="Printable schedule">
      <h1>{document.heading}</h1>
      <p className="calendar-print-copy__meta">{document.rangeLabel}</p>
      <p className="calendar-print-copy__meta">
        Time zone: {document.timezone}
      </p>
      <p className="calendar-print-copy__meta">
        People: {document.legend.join(", ") || "No selected people"}
      </p>
      {document.days.length ? (
        document.days.map((day, page) => (
          <section
            className={`calendar-print-copy__day${day.continued ? " is-continued" : ""}`}
            key={`${day.date}:${String(page)}`}
          >
            <h2>
              {day.label}
              {day.continued ? " (continued)" : ""}
            </h2>
            {day.items.map((item, index) => (
              <article key={`${day.date}:${String(page)}:${String(index)}`}>
                <time>{item.time}</time>
                <strong>{item.title}</strong>
              </article>
            ))}
          </section>
        ))
      ) : (
        <p>No event plans in this range.</p>
      )}
    </section>
  );
}
