import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { PermissionsAndroid, Platform } from "react-native";

import { ApiClientError, apiClient } from "../../api/client";
import type {
  AuthSessionResponse,
  FamilyModule,
  NotificationItem,
} from "../../api/models";
import { useNativePush } from "../../features/notifications/lib/useNativePush.android";
import { NotificationsScreen } from "./NotificationsScreen";

const directOff = {
  binding: null,
  modules: [],
  permitted: true,
  lastSyncMs: 0,
  validUntilMs: 0,
};
const mockNative = {
  status: jest.fn(async () => ({ ...directOff })),
  enable: jest.fn(async (..._args: unknown[]) => ({ ...directOff })),
  sync: jest.fn(async () => ({ ...directOff })),
  disable: jest.fn(async () => undefined),
  takeOpened: jest.fn(async () => false),
};
const mockRequireOptionalNativeModule = jest.fn((name: string) =>
  name === "FamilyDirectAlerts" ? mockNative : null,
);

jest.mock("expo-modules-core", () => ({
  ...jest.requireActual<typeof import("expo-modules-core")>(
    "expo-modules-core",
  ),
  requireOptionalNativeModule: (name: string) =>
    mockRequireOptionalNativeModule(name),
}));

const session: AuthSessionResponse = {
  user: {
    id: 501,
    household_id: 902,
    email: "legacy-android@example.test",
    role: "PARENT",
    is_household_owner: false,
  },
};
const modules: FamilyModule[] = [
  { key: "calendar", name: "Calendar", description: "Calendar" },
  { key: "chores", name: "Chores", description: "Chores" },
];
const notification: NotificationItem = {
  id: 73,
  module_key: "chores",
  category: "reminder",
  severity: "info",
  title: "Laundry is ready",
  body: "The household inbox still works.",
  link_url: "",
  read_at: null,
  created_at: "2026-12-24T08:00:00Z",
  expires_at: null,
};

function LegacyAndroidNotifications() {
  const nativePush = useNativePush(session, modules, jest.fn());
  return (
    <NotificationsScreen
      modules={modules}
      session={session}
      onNavigate={jest.fn()}
      nativePush={nativePush}
    />
  );
}

describe("NotificationsScreen on an older Android direct-alert server", () => {
  let notificationRead = false;

  beforeEach(() => {
    notificationRead = false;
    jest.spyOn(Platform, "Version", "get").mockReturnValue(33);
    jest
      .spyOn(PermissionsAndroid, "request")
      .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
    jest.spyOn(apiClient, "listNotifications").mockImplementation(async () => ({
      items: [
        {
          ...notification,
          read_at: notificationRead ? "2026-12-24T08:05:00Z" : null,
        },
      ],
      unread_count: notificationRead ? 0 : 1,
    }));
    jest.spyOn(apiClient, "markNotificationRead").mockImplementation(async () => {
      notificationRead = true;
    });
    jest.spyOn(apiClient, "getNotificationSettings").mockResolvedValue({});
    jest.spyOn(apiClient, "updateNotificationSettings").mockResolvedValue({} as never);
    jest.spyOn(apiClient, "calendarReminderPreferences").mockResolvedValue({} as never);
    jest.spyOn(apiClient, "calendarReminderPreferencesUpdate").mockResolvedValue({} as never);
    jest.spyOn(apiClient, "directAlertSnapshot").mockRejectedValue(
      new ApiClientError(404, "Direct alert snapshot is unavailable.", {
        detail: "Not Found",
      }),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it.each(["Calendar", "Chores"])(
    "keeps inbox access but refuses %s enrollment before any preference write",
    async (moduleName) => {
      const view = render(<LegacyAndroidNotifications />);

      expect(await screen.findByText("Laundry is ready")).toBeTruthy();
      fireEvent.press(screen.getByRole("button", { name: "Settings" }));
      await screen.findByText("Phone reminders are off. Choose what to enable.");

      fireEvent.press(
        screen.getByRole("button", {
          name: `Enable ${moduleName} device notifications`,
        }),
      );

      expect(
        await screen.findByText("Could not verify phone reminders. Try again."),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Retry device notifications" }),
      ).toBeTruthy();
      expect(apiClient.directAlertSnapshot).toHaveBeenCalledTimes(1);
      expect(mockNative.enable).not.toHaveBeenCalled();
      expect(apiClient.calendarReminderPreferences).not.toHaveBeenCalled();
      expect(apiClient.calendarReminderPreferencesUpdate).not.toHaveBeenCalled();
      expect(apiClient.updateNotificationSettings).not.toHaveBeenCalled();

      fireEvent.press(screen.getByRole("button", { name: "Inbox" }));
      fireEvent.press(
        screen.getByRole("button", { name: "Mark read: Laundry is ready" }),
      );
      await waitFor(() =>
        expect(apiClient.markNotificationRead).toHaveBeenCalledWith(73),
      );
      expect(await screen.findByText("0 unread")).toBeTruthy();
      expect(screen.getByText("Laundry is ready")).toBeTruthy();

      view.unmount();
    },
  );
});
