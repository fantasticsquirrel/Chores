import type { CalendarReminderPreferences } from "@family-manager/family-api";
import { fireEvent, render, screen } from "@testing-library/react";

import { apiClient } from "../../../api";
import { AuthContext } from "../../../auth/context";
import { CalendarAccessSettingsDialog } from "./CalendarAccessSettingsDialog";

const preferences: CalendarReminderPreferences = {
  version: 4,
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

describe("CalendarAccessSettingsDialog", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "calendarReminderPreferences").mockResolvedValue({
      preferences,
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("keeps display choices and exposes the full personal reminder editor", () => {
    const onWeekStartChange = vi.fn();
    const onTimeFormatChange = vi.fn();
    const onPreferenceChange = vi.fn();
    const onSavePreferences = vi.fn();
    const onSetBrowserPush = vi.fn();

    render(
      <AuthContext.Provider
        value={{
          status: "authenticated",
          user: {
            id: 2,
            household_id: 7,
            email: "parent@example.test",
            role: "PARENT",
            child_id: null,
            is_household_owner: false,
          },
          moduleKeys: ["calendar"],
          manageableModuleKeys: [],
          setAuthenticatedSession: vi.fn(),
          refreshModuleAccess: vi.fn(),
          clearSession: vi.fn(),
          logout: vi.fn(),
        }}
      >
        <CalendarAccessSettingsDialog
          weekStart="SU"
          timeFormat="12h"
          preferences={preferences}
          busy={false}
          onClose={vi.fn()}
          onWeekStartChange={onWeekStartChange}
          onTimeFormatChange={onTimeFormatChange}
          onPreferenceChange={onPreferenceChange}
          onSavePreferences={onSavePreferences}
          onSetBrowserPush={onSetBrowserPush}
        />
      </AuthContext.Provider>,
    );

    fireEvent.change(screen.getByLabelText("Week starts"), {
      target: { value: "MO" },
    });
    fireEvent.change(screen.getByLabelText("Time format"), {
      target: { value: "24h" },
    });
    fireEvent.change(screen.getByLabelText("Timed reminder 1 type"), {
      target: { value: "time_to_leave" },
    });
    fireEvent.click(screen.getByLabelText("Morning digest"));
    fireEvent.click(
      screen.getByRole("button", { name: "Enable Calendar browser alerts" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save reminder settings" }),
    );

    expect(onWeekStartChange).toHaveBeenCalledWith("MO");
    expect(onTimeFormatChange).toHaveBeenCalledWith("24h");
    expect(onPreferenceChange).toHaveBeenCalledWith({
      default_timed_rules: [{ kind: "time_to_leave", channels: ["in_app"] }],
    });
    expect(onPreferenceChange).toHaveBeenCalledWith({ morning_digest: true });
    expect(onSetBrowserPush).toHaveBeenCalledWith(true);
    expect(onSavePreferences).toHaveBeenCalledOnce();
    expect(screen.queryByText(/approval|export|pair display/i)).toBeNull();
  });
});
