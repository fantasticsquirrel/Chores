import type { ReactElement } from "react";

export function DisplayBoundaryView({
  clock,
  timezone,
}: {
  clock: Date;
  timezone: string;
}): ReactElement {
  const date = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: timezone,
  }).format(clock);
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  }).format(clock);
  return (
    <main
      aria-busy="true"
      aria-label="Calendar updating"
      className="calendar-display calendar-display--boundary"
    >
      <time dateTime={clock.toISOString()}>{time}</time>
      <p>{date}</p>
      <p role="status">Updating calendar…</p>
    </main>
  );
}
