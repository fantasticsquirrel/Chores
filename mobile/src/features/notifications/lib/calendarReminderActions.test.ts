import { describe, expect, it } from "vitest";
import type { NotificationItem } from "../../../api/models";

import {
  availableCalendarReminder,
  customSnoozeUntil,
  snoozeUntil,
} from "./calendarReminderActions";

const item = {
  id: 8,
  module_key: "calendar",
  category: "upcoming",
  severity: "info",
  title: "Plan",
  body: "Soon",
  link_url: "",
  read_at: null,
  created_at: "2026-12-18T10:00:00Z",
  expires_at: null,
  link_metadata: {
    notification_id: 8,
    module_key: "calendar",
    link: { kind: "calendar_event", event_id: "event-1" },
    reminder: {
      id: "trigger-1",
      expires_at: "2026-12-18T12:00:00Z",
      series: true,
    },
  },
} as NotificationItem;

const malformedNotification: NotificationItem & {
  link_metadata: NonNullable<NotificationItem["link_metadata"]> & {
    unexpected: boolean;
  };
} = {
  ...item,
  link_metadata: {
    notification_id: 8,
    module_key: "calendar",
    link: { kind: "calendar_event", event_id: "event-1" },
    reminder: {
      id: "trigger-1",
      expires_at: "2026-12-18T12:00:00Z",
      series: true,
    },
    unexpected: true,
  },
};

describe("calendar inbox reminder validation", () => {
  it("accepts only a matching authorized inbox shape with a future UTC expiry", () => {
    expect(
      availableCalendarReminder(item, Date.parse("2026-12-18T10:00:00Z")),
    ).toEqual({
      id: "trigger-1",
      expiresAt: "2026-12-18T12:00:00Z",
      series: true,
    });
    expect(
      availableCalendarReminder(
        { ...item, id: 9 },
        Date.parse("2026-12-18T10:00:00Z"),
      ),
    ).toBeNull();
    expect(
      availableCalendarReminder(
        malformedNotification,
        Date.parse("2026-12-18T10:00:00Z"),
      ),
    ).toBeNull();
    expect(
      availableCalendarReminder(item, Date.parse("2026-12-18T12:00:00Z")),
    ).toBeNull();
  });

  it("bounds preset and custom snoozes strictly before expiry", () => {
    const now = Date.parse("2026-12-18T10:00:00Z");
    expect(snoozeUntil(5, "2026-12-18T12:00:00Z", now)).toBe(
      "2026-12-18T10:05:00.000Z",
    );
    expect(snoozeUntil(30, "2026-12-18T10:20:00Z", now)).toBeNull();
    expect(
      customSnoozeUntil("2026-12-18T11:15Z", "2026-12-18T12:00:00Z", now),
    ).toBe("2026-12-18T11:15:00.000Z");
    expect(
      customSnoozeUntil("2026-12-18T12:00Z", "2026-12-18T12:00:00Z", now),
    ).toBeNull();
    expect(
      customSnoozeUntil("2026-12-18T11:15+01:00", "2026-12-18T12:00:00Z", now),
    ).toBeNull();
  });
});
