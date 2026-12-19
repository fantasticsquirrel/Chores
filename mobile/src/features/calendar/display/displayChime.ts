import type { CalendarDisplayFeedItem } from "@family-manager/family-api/models/calendar";

const LOCAL_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function zonedParts(instant: Date, timezone: string): LocalParts | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZone: timezone,
    }).formatToParts(instant);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    return {
      year: value("year"),
      month: value("month"),
      day: value("day"),
      hour: value("hour"),
      minute: value("minute"),
      second: value("second"),
    };
  } catch {
    return null;
  }
}

function localInstant(value: string, timezone: string): number | null {
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match) return null;
  const desired: LocalParts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6] ?? 0),
  };
  const desiredUtc = Date.UTC(
    desired.year,
    desired.month - 1,
    desired.day,
    desired.hour,
    desired.minute,
    desired.second,
  );
  let candidate = desiredUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = zonedParts(new Date(candidate), timezone);
    if (!actual) return null;
    const representedUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const adjustment = desiredUtc - representedUtc;
    if (adjustment === 0) return candidate;
    candidate += adjustment;
  }
  return null;
}

export function dueDisplayChimes(
  items: CalendarDisplayFeedItem[],
  timezone: string,
  now: Date,
): string[] {
  const currentMinute = Math.floor(now.getTime() / 60_000);
  return items.flatMap((item) => {
    if (item.all_day || !item.safe_label.trim()) return [];
    const start = localInstant(item.start, timezone);
    if (start === null || Math.floor(start / 60_000) - 5 !== currentMinute)
      return [];
    return [
      `${item.id}\u0000${item.original_occurrence_key}\u0000${item.start}`,
    ];
  });
}
