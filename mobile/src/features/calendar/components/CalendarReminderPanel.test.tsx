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
import type { CalendarReminderPreferences } from "@family-manager/family-api/models/calendar";

import { apiClient, ApiClientError } from "../../../api/client";
import { CalendarReminderPanel } from "./CalendarReminderPanel";

const preferences: CalendarReminderPreferences = {
  version: 2,
  default_timed_rules: [
    { kind: "offset", amount: 15, unit: "minutes", channels: ["in_app"] },
  ],
  default_all_day_rules: [
    { kind: "local_time", local_time: "18:00", channels: ["in_app"] },
  ],
  categories: [],
  invitations: true,
  upcoming: true,
  request_decisions: true,
  changes: true,
  cancellations: true,
  conflict_alerts: true,
  morning_digest: false,
  weekly_digest: false,
  quiet_hours: {
    enabled: true,
    start: "21:00",
    end: "07:00",
    timezone: "Europe/Berlin",
  },
  channel_states: [
    { channel: "in_app", state: "enabled" },
    { channel: "browser_push", state: "disabled" },
    { channel: "native_push", state: "disabled" },
  ],
};

describe("CalendarReminderPanel", () => {
  beforeEach(() => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [
        {
          id: "11111111-1111-1111-1111-111111111111",
          kind: "child",
          display_name: "Mira",
          accent: "#123456",
          active_from: null,
          active_until: null,
          is_self: false,
          can_view: true,
          can_schedule: true,
        },
      ],
      timezone: "Europe/Berlin",
      default_member_id: "11111111-1111-1111-1111-111111111111",
    });
    jest.spyOn(apiClient, "calendarReminderPreferences").mockResolvedValue({
      preferences,
      next_alert: {
        at: "2026-12-19T10:00:00Z",
        channel: "in_app",
        state: "enabled",
      },
    });
    jest
      .spyOn(apiClient, "calendarReminderPreferencesUpdate")
      .mockResolvedValue({
        result: { ...preferences, invitations: false, version: 3 },
        operation_id: "saved",
        replayed: false,
        affected_dates: [],
      });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("sends an explicit editable allowlist without channel_states", async () => {
    render(<CalendarReminderPanel onClose={jest.fn()} />);
    await screen.findByLabelText("invitations");
    fireEvent(screen.getByLabelText("invitations"), "valueChange", false);
    fireEvent.press(
      screen.getByRole("button", { name: "Save reminder preferences" }),
    );
    await screen.findByText("Calendar reminder settings saved.");
    const request = jest.mocked(apiClient.calendarReminderPreferencesUpdate)
      .mock.calls[0]?.[0];
    expect(request?.expected_version).toBe(2);
    expect(request?.changes).toMatchObject({
      invitations: false,
      native_push_state: "disabled",
      browser_push_state: "disabled",
    });
    expect(request?.changes).not.toHaveProperty("channel_states");
    expect(request?.changes).not.toHaveProperty("version");
  });

  it("refreshes authoritative settings on a version conflict", async () => {
    jest
      .mocked(apiClient.calendarReminderPreferencesUpdate)
      .mockRejectedValueOnce(
        new ApiClientError(409, "stale", { error: { code: "stale_version" } }),
      );
    render(<CalendarReminderPanel onClose={jest.fn()} />);
    await screen.findByText("upcoming");
    fireEvent(screen.getByLabelText("upcoming"), "valueChange", false);
    fireEvent.press(
      screen.getByRole("button", { name: "Save reminder preferences" }),
    );
    await screen.findByText(
      "Settings changed elsewhere. The latest settings are shown.",
    );
    await waitFor(() =>
      expect(apiClient.calendarReminderPreferences).toHaveBeenCalledTimes(2),
    );
  });

  it("lets managing parents change a child's times without channel controls", async () => {
    const childDefaults = {
      member_id: "11111111-1111-1111-1111-111111111111",
      display_name: "Mira",
      version: 1,
      default_timed_rules: [
        { kind: "offset" as const, amount: 15, unit: "minutes" as const },
      ],
      default_all_day_rules: [
        { kind: "local_time" as const, local_time: "18:00" },
      ],
      timed_opted_out: false,
      all_day_opted_out: false,
    };
    jest.spyOn(apiClient, "calendarChildReminderDefaults").mockResolvedValue({
      defaults: childDefaults,
    });
    jest
      .spyOn(apiClient, "calendarChildReminderDefaultsUpdate")
      .mockResolvedValue({
        result: { ...childDefaults, version: 2 },
        operation_id: "saved",
        replayed: false,
        affected_dates: [],
      });
    render(<CalendarReminderPanel canManageSupervised onClose={jest.fn()} />);
    fireEvent.press(
      await screen.findByRole("button", { name: "Edit Mira defaults" }),
    );
    fireEvent.changeText(
      await screen.findByLabelText("Mira timed reminder 1 amount"),
      "30",
    );
    expect(screen.queryByText(/native push consent/i)).toBeOnTheScreen();
    fireEvent.press(
      screen.getByRole("button", { name: "Save Mira default times" }),
    );
    await screen.findByText("Mira's default times were saved.");
    expect(apiClient.calendarChildReminderDefaultsUpdate).toHaveBeenCalledWith(
      childDefaults.member_id,
      expect.objectContaining({
        changes: expect.objectContaining({
          default_timed_rules: [
            { kind: "offset", amount: 30, unit: "minutes" },
          ],
        }),
      }),
    );
  });
});
