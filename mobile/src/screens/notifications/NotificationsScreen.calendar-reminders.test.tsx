import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { apiClient } from "../../api/client";
import type {
  AuthSessionResponse,
  FamilyModule,
  NotificationItem,
} from "../../api/models";
import { NotificationsScreen } from "./NotificationsScreen";

const session: AuthSessionResponse = {
  user: {
    id: 1,
    household_id: 2,
    email: "p@example.test",
    role: "PARENT",
    is_household_owner: false,
  },
};
const calendar: FamilyModule = {
  key: "calendar",
  name: "Calendar",
  description: "Calendar",
  can_manage: false,
};
const reminderItem = {
  id: 41,
  module_key: "calendar",
  category: "upcoming",
  severity: "info",
  title: "Practice soon",
  body: "Upcoming plan",
  link_url: "",
  read_at: null,
  created_at: "2026-12-18T10:00:00Z",
  expires_at: null,
  link_metadata: {
    notification_id: 41,
    module_key: "calendar",
    link: { kind: "calendar_event", event_id: "event-1" },
    reminder: {
      id: "trigger-1",
      expires_at: "2099-12-18T12:00:00Z",
      series: true,
    },
  },
} as NotificationItem;

describe("Calendar reminder inbox actions", () => {
  beforeEach(() => {
    jest
      .spyOn(apiClient, "listNotifications")
      .mockResolvedValue({ items: [reminderItem], unread_count: 1 });
    jest.spyOn(apiClient, "getNotificationSettings").mockResolvedValue({});
    jest.spyOn(apiClient, "calendarReminderSnooze").mockResolvedValue({
      result: { reminder_id: "trigger-1", until: "2099-01-01T00:00:00Z" },
      operation_id: "x",
      replayed: false,
      affected_dates: [],
    });
    jest.spyOn(apiClient, "calendarReminderDismiss").mockResolvedValue({
      result: { reminder_id: "trigger-1" },
      operation_id: "x",
      replayed: false,
      affected_dates: [],
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("snoozes from authenticated metadata and refreshes the inbox", async () => {
    render(
      <NotificationsScreen
        modules={[calendar]}
        session={session}
        onNavigate={jest.fn()}
      />,
    );
    await screen.findByText("Practice soon");
    fireEvent.press(screen.getByRole("button", { name: "Snooze 5 min" }));
    await waitFor(() =>
      expect(apiClient.calendarReminderSnooze).toHaveBeenCalledTimes(1),
    );
    expect(apiClient.calendarReminderSnooze).toHaveBeenCalledWith("trigger-1", {
      operation_id: expect.any(String),
      until: expect.stringMatching(/Z$/),
    });
    await waitFor(() =>
      expect(apiClient.listNotifications).toHaveBeenCalledTimes(2),
    );
  });

  it("retries a failed action with the identical idempotent request", async () => {
    jest
      .mocked(apiClient.calendarReminderSnooze)
      .mockRejectedValueOnce(new Error("offline"));
    render(
      <NotificationsScreen
        modules={[calendar]}
        session={session}
        onNavigate={jest.fn()}
      />,
    );
    await screen.findByText("Practice soon");
    fireEvent.press(screen.getByRole("button", { name: "Snooze 10 min" }));
    await screen.findByText("offline");
    const first = jest.mocked(apiClient.calendarReminderSnooze).mock.calls[0];
    fireEvent.press(screen.getByRole("button", { name: "Snooze 10 min" }));
    await waitFor(() =>
      expect(apiClient.calendarReminderSnooze).toHaveBeenCalledTimes(2),
    );
    expect(jest.mocked(apiClient.calendarReminderSnooze).mock.calls[1]).toEqual(
      first,
    );
  });

  it("dismisses or mutes only a valid series reminder and rejects unexpected metadata", async () => {
    const view = render(
      <NotificationsScreen
        modules={[calendar]}
        session={session}
        onNavigate={jest.fn()}
      />,
    );
    await screen.findByText("Practice soon");
    fireEvent.press(screen.getByRole("button", { name: "Mute this series" }));
    await waitFor(() =>
      expect(apiClient.calendarReminderDismiss).toHaveBeenCalledWith(
        "trigger-1",
        { operation_id: expect.any(String), mute_series: true },
      ),
    );
    jest.mocked(apiClient.listNotifications).mockResolvedValue({
      items: [
        {
          ...reminderItem,
          link_metadata: {
            notification_id: 41,
            module_key: "calendar",
            link: { kind: "calendar_home" },
            reminder: {
              id: "raw",
              expires_at: "2099-12-18T12:00:00Z",
              series: true,
            },
            url: "https://evil.test",
          },
        } as NotificationItem,
      ],
      unread_count: 1,
    });
    view.rerender(
      <NotificationsScreen
        modules={[calendar]}
        session={{ ...session, user: { ...session.user, id: 2 } }}
        onNavigate={jest.fn()}
      />,
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Mute this series" }),
      ).toBeNull(),
    );
  });
});
