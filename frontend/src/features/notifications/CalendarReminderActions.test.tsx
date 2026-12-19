import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ApiClientError, apiClient, type NotificationItem } from "../../api";
import { CalendarReminderActions } from "./CalendarReminderActions";

const item: NotificationItem = {
  id: 21,
  module_key: "calendar",
  category: "upcoming",
  severity: "info",
  title: "Calendar reminder",
  body: "Open Calendar for details.",
  link_url: "",
  read_at: null,
  created_at: "2099-01-01T10:00:00Z",
  expires_at: "2099-01-01T14:00:00Z",
  link_metadata: {
    notification_id: 21,
    module_key: "calendar",
    link: { kind: "calendar_event", event_id: "event-21" },
    reminder: {
      id: "reminder-21",
      expires_at: "2099-01-01T14:00:00Z",
      series: true,
    },
  },
};

describe("CalendarReminderActions", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "calendarReminderSnooze").mockResolvedValue({
      result: { reminder_id: "reminder-21", until: "2099-01-01T12:05:00Z" },
      operation_id: "operation",
      replayed: false,
      affected_dates: [],
    });
    vi.spyOn(apiClient, "calendarReminderDismiss").mockResolvedValue({
      result: { reminder_id: "reminder-21" },
      operation_id: "operation",
      replayed: false,
      affected_dates: [],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("snoozes from validated metadata and refreshes the inbox", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const now = new Date("2099-01-01T12:00:00Z");
    render(
      <CalendarReminderActions
        item={item}
        now={() => now}
        onRefresh={refresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Snooze 5 minutes" }));

    await waitFor(() =>
      expect(apiClient.calendarReminderSnooze).toHaveBeenCalledWith(
        "reminder-21",
        {
          operation_id: expect.any(String),
          until: "2099-01-01T12:05:00.000Z",
        },
      ),
    );
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("retries a transient failure with the same idempotency operation", async () => {
    vi.mocked(apiClient.calendarReminderDismiss)
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({
        result: { reminder_id: "reminder-21" },
        operation_id: "operation",
        replayed: false,
        affected_dates: [],
      });
    render(
      <CalendarReminderActions
        item={item}
        now={() => new Date("2099-01-01T12:00:00Z")}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Mute this series" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    const first = vi.mocked(apiClient.calendarReminderDismiss).mock.calls[0][1];
    expect(apiClient.calendarReminderDismiss).toHaveBeenCalledWith(
      "reminder-21",
      expect.objectContaining({ mute_series: true }),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Retry reminder action" }),
    );
    await waitFor(() =>
      expect(apiClient.calendarReminderDismiss).toHaveBeenCalledTimes(2),
    );
    expect(
      vi.mocked(apiClient.calendarReminderDismiss).mock.calls[1][1],
    ).toEqual(first);
  });

  it("treats revoked reminders as unavailable and refreshes", async () => {
    vi.mocked(apiClient.calendarReminderDismiss).mockRejectedValueOnce(
      new ApiClientError(409, "Already dismissed", {
        error: { code: "stale_version" },
      }),
    );
    const refresh = vi.fn().mockResolvedValue(undefined);
    render(
      <CalendarReminderActions
        item={item}
        now={() => new Date("2099-01-01T12:00:00Z")}
        onRefresh={refresh}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This reminder is no longer available.",
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: "Retry reminder action" }),
    ).not.toBeInTheDocument();
  });

  it("renders nothing for a generic or mismatched notification", () => {
    const { container } = render(
      <CalendarReminderActions
        item={{ ...item, link_metadata: null }}
        onRefresh={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("validates a custom snooze and ignores a late result after unmount", async () => {
    let finish!: (
      value: Awaited<ReturnType<typeof apiClient.calendarReminderSnooze>>,
    ) => void;
    vi.mocked(apiClient.calendarReminderSnooze).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <CalendarReminderActions
        item={item}
        now={() => new Date("2099-01-01T12:00:00Z")}
        onRefresh={refresh}
      />,
    );
    const customTime = "2099-01-01T13:20";
    fireEvent.change(screen.getByLabelText("Custom snooze"), {
      target: { value: customTime },
    });
    fireEvent.click(screen.getByRole("button", { name: "Set custom snooze" }));
    expect(apiClient.calendarReminderSnooze).toHaveBeenCalledWith(
      "reminder-21",
      expect.objectContaining({ until: new Date(customTime).toISOString() }),
    );
    unmount();
    finish({
      result: { reminder_id: "reminder-21", until: "2099-01-01T12:20:00Z" },
      operation_id: "operation",
      replayed: false,
      affected_dates: [],
    });
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();
  });
});
