import type { NotificationItem } from "../../api";

import {
  calendarInboxTarget,
  calendarReminderFromNotification,
  notificationLandingStateId,
  notificationLandingId,
  snoozeUntil,
} from "./calendarInbox";

function notification(
  overrides: Partial<NotificationItem> = {},
): NotificationItem {
  return {
    id: 17,
    module_key: "calendar",
    category: "upcoming",
    severity: "info",
    title: "Plan coming up",
    body: "Open Calendar for details.",
    link_url: "/chore/calendar?event=server-value",
    read_at: null,
    created_at: "2026-12-18T10:00:00Z",
    expires_at: "2026-12-18T13:00:00Z",
    link_metadata: {
      notification_id: 17,
      module_key: "calendar",
      link: {
        kind: "calendar_event",
        event_id: "event/one",
        original_occurrence_key: "2026-12-18T13:00:00",
      },
      reminder: {
        id: "reminder-17",
        expires_at: "2026-12-18T13:00:00Z",
        series: true,
      },
    },
    ...overrides,
  };
}

describe("calendar inbox metadata", () => {
  const now = new Date("2026-12-18T12:00:00Z");

  it("accepts only a matching, upcoming Calendar event reminder", () => {
    expect(calendarReminderFromNotification(notification(), now)).toEqual({
      id: "reminder-17",
      expiresAt: "2026-12-18T13:00:00Z",
      series: true,
    });
    expect(calendarInboxTarget(notification())).toBe(
      "/calendar?event=event%2Fone&occurrence=2026-12-18T13%3A00%3A00",
    );
  });

  it.each([
    { notification_id: 18 },
    { module_key: "chores" },
    { link: { kind: "calendar_home" } },
    {
      reminder: {
        id: "reminder-17",
        expires_at: "2026-12-18T11:00:00Z",
        series: false,
      },
    },
    {
      reminder: {
        id: "reminder-17",
        expires_at: "2026-12-18T13:00:00+00:00",
        series: false,
      },
    },
  ])("rejects mismatched or unavailable metadata %#", (metadataChange) => {
    const item = notification();
    item.link_metadata = {
      ...item.link_metadata!,
      ...metadataChange,
    } as NotificationItem["link_metadata"];
    expect(calendarReminderFromNotification(item, now)).toBeNull();
  });

  it("does not use an untrusted Calendar link_url when metadata is invalid", () => {
    expect(
      calendarInboxTarget(
        notification({
          link_url: "https://attacker.example/collect",
          link_metadata: null,
        }),
      ),
    ).toBeNull();
  });

  it("parses only positive integer landing IDs and bounds snoozes by expiry", () => {
    expect(notificationLandingId("?notification=17")).toBe(17);
    expect(notificationLandingId("?notification=017")).toBeNull();
    expect(
      notificationLandingId("?notification=17&notification=18"),
    ).toBeNull();
    expect(notificationLandingId("?notification=17x")).toBeNull();
    expect(notificationLandingId("?notification=-1")).toBeNull();
    expect(notificationLandingId("?notification=9007199254740992")).toBeNull();
    expect(notificationLandingStateId({ notificationId: 17 })).toBe(17);
    expect(
      notificationLandingStateId({
        notificationId: 17,
        returnTo: "https://attacker.example/collect",
      }),
    ).toBeNull();
    expect(notificationLandingStateId({ notificationId: "17" })).toBeNull();
    expect(snoozeUntil(now, 30, "2026-12-18T13:00:00Z")).toBe(
      "2026-12-18T12:30:00.000Z",
    );
    expect(snoozeUntil(now, 90, "2026-12-18T13:00:00Z")).toBeNull();
  });
});
