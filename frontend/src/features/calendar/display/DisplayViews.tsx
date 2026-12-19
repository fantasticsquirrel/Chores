import type {
  CalendarDisplayFeed,
  CalendarDisplayFeedItem,
  CalendarDisplayPreset,
} from "@family-manager/family-api";
import { useEffect, useState, type ReactElement } from "react";

import {
  addCalendarDays,
  buildCalendarMonth,
  formatCalendarDay,
} from "../lib/calendarDate";
import {
  choreCountOnDate,
  choreLabel,
  formatDisplayItemTime,
  itemsOnDate,
  remainingItemsOnDate,
  zonedClock,
} from "./displayTime";

export function DisplayViews({
  feed,
  preset,
  clock,
  reducedMotion = false,
}: {
  feed: CalendarDisplayFeed;
  preset: CalendarDisplayPreset;
  clock: Date;
  reducedMotion?: boolean;
}): ReactElement {
  if (preset === "today")
    return (
      <TodayView feed={feed} clock={clock} reducedMotion={reducedMotion} />
    );
  if (preset === "week")
    return <WeekView feed={feed} clock={clock} reducedMotion={reducedMotion} />;
  return <MonthView feed={feed} clock={clock} reducedMotion={reducedMotion} />;
}

function TodayView({
  feed,
  clock,
  reducedMotion,
}: {
  feed: CalendarDisplayFeed;
  clock: Date;
  reducedMotion: boolean;
}): ReactElement {
  const date = feed.household_date;
  const localClock = zonedClock(clock, feed.timezone);
  const items = remainingItemsOnDate(feed, date, localClock);
  const timed = items.filter((item) => !item.all_day);
  const current =
    timed.find(
      (item) =>
        item.start <= localClock.dateTime && item.end > localClock.dateTime,
    ) ?? items.find((item) => item.all_day);
  const next = timed.find((item) => item.start > localClock.dateTime);
  const chores = choreCountOnDate(feed, date);
  const visible = rotatingWindow(items, 5, clock, reducedMotion);
  return (
    <section className="display-today" aria-label="Current plan">
      <header className="display-today__intro">
        <h1>{formatCalendarDay(date, { weekday: "long" })}</h1>
        <p className="display-today__date">
          {formatCalendarDay(date, {
            month: "long",
            day: "numeric",
            year: "numeric",
          })}
        </p>
        <time dateTime={localClock.dateTime} className="display-clock">
          {clock.toLocaleTimeString([], {
            timeZone: feed.timezone,
            hour: "numeric",
            minute: "2-digit",
          })}
        </time>
      </header>
      <div className="display-agenda">
        <h2>Today together</h2>
        <p className="display-now">
          Now · {current?.safe_label ?? "Free time"}
        </p>
        {next ? (
          <p className="display-next">
            Next · {formatDisplayItemTime(next, date)} · {next.safe_label}
          </p>
        ) : null}
        {chores > 0 ? (
          <p className="display-chore-count">{choreLabel(chores)}</p>
        ) : null}
        {items.length === 0 && chores === 0 ? (
          <p className="display-empty">A quiet day together.</p>
        ) : null}
        <div className="display-agenda__items">
          {visible.map((item) => (
            <DisplayEvent
              key={item.id}
              item={item}
              date={date}
              current={item === current}
            />
          ))}
        </div>
        {items.length > visible.length ? (
          <p className="display-overflow">
            Showing {visible.length} of {items.length} plans
          </p>
        ) : null}
      </div>
    </section>
  );
}

function WeekView({
  feed,
  clock,
  reducedMotion,
}: {
  feed: CalendarDisplayFeed;
  clock: Date;
  reducedMotion: boolean;
}): ReactElement {
  const capacity = useWeekEventCapacity();
  const dates = Array.from({ length: 7 }, (_, index) =>
    addCalendarDays(feed.household_date, index),
  );
  return (
    <section className="display-period" aria-label="Seven day schedule">
      <header>
        <p className="display-kicker">The week ahead</p>
        <h1>
          {formatCalendarDay(dates[0], { month: "long", day: "numeric" })}–
          {formatCalendarDay(dates[6], { month: "long", day: "numeric" })}
        </h1>
      </header>
      <div className="display-week">
        {dates.map((date) => {
          const items = itemsOnDate(feed, date);
          const visible = rotatingWindow(items, capacity, clock, reducedMotion);
          const chores = choreCountOnDate(feed, date);
          return (
            <article
              key={date}
              data-testid="display-week-day"
              aria-label={formatCalendarDay(date, {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
              className={date === feed.household_date ? "is-today" : undefined}
            >
              <h2>
                {formatCalendarDay(date, { weekday: "short", day: "numeric" })}
              </h2>
              {visible.map((item) => (
                <DisplayEvent key={item.id} item={item} date={date} />
              ))}
              {chores > 0 ? (
                <p className="display-chore-count">{choreLabel(chores)}</p>
              ) : null}
              {items.length > visible.length ? (
                <p className="display-overflow">{items.length} plans</p>
              ) : null}
              {items.length === 0 && chores === 0 ? (
                <p className="display-empty">—</p>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function useWeekEventCapacity(): number {
  const capacity = () =>
    window.innerHeight < 520 ? 1 : window.innerHeight < 700 ? 2 : 3;
  const [value, setValue] = useState(capacity);
  useEffect(() => {
    const update = () => setValue(capacity());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return value;
}

function MonthView({
  feed,
  clock,
  reducedMotion,
}: {
  feed: CalendarDisplayFeed;
  clock: Date;
  reducedMotion: boolean;
}): ReactElement {
  const cells = buildCalendarMonth(feed.household_date, "MO");
  return (
    <section
      className="display-period display-period--month"
      aria-label="Month grid"
    >
      <header>
        <p className="display-kicker">Family month</p>
        <h1>
          {formatCalendarDay(feed.household_date, {
            month: "long",
            year: "numeric",
          })}
        </h1>
      </header>
      <div className="display-month" role="grid">
        {(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const).map(
          (day) => (
            <div
              className="display-month__weekday"
              role="columnheader"
              key={day}
            >
              {day}
            </div>
          ),
        )}
        {cells.map((cell) => {
          if (!cell.inMonth) {
            return (
              <div
                key={cell.date}
                data-testid="display-month-cell"
                role="gridcell"
              />
            );
          }
          const items = itemsOnDate(feed, cell.date);
          const visible = rotatingWindow(items, 1, clock, reducedMotion);
          const chores = choreCountOnDate(feed, cell.date);
          return (
            <div
              key={cell.date}
              data-testid="display-month-cell"
              role="gridcell"
              aria-label={formatCalendarDay(cell.date, {
                month: "long",
                day: "numeric",
              })}
              className={
                cell.date === feed.household_date ? "is-today" : undefined
              }
            >
              <b>{Number(cell.date.slice(8))}</b>
              {visible.map((item) => (
                <span className="display-month__event" key={item.id}>
                  <small>{formatDisplayItemTime(item, cell.date)}</small>
                  {item.safe_label}
                </span>
              ))}
              {items.length > 1 ? (
                <span className="display-overflow">{items.length} plans</span>
              ) : null}
              {chores > 0 ? (
                <span className="display-chore-count">
                  {choreLabel(chores)}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function DisplayEvent({
  item,
  date,
  current = false,
}: {
  item: CalendarDisplayFeedItem;
  date: string;
  current?: boolean;
}): ReactElement {
  return (
    <article className={`display-event${current ? " is-current" : ""}`}>
      <time>{formatDisplayItemTime(item, date)}</time>
      <h3>{item.safe_label}</h3>
    </article>
  );
}

function rotatingWindow<T>(
  items: T[],
  size: number,
  clock: Date,
  reducedMotion: boolean,
): T[] {
  if (items.length <= size || reducedMotion) return items.slice(0, size);
  const pageCount = Math.ceil(items.length / size);
  const page = Math.floor(clock.getTime() / 15_000) % pageCount;
  return items.slice(page * size, page * size + size);
}
