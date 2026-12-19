import type { CalendarReminderPreferences } from "@family-manager/family-api";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";

import { apiClient } from "../../../api";
import { CalendarReminderPreferencesSection } from "./CalendarReminderPreferencesSection";

vi.mock("../../../auth/useAuth", () => ({
  useAuth: () => ({ user: { role: "CHILD" }, manageableModuleKeys: [] }),
}));

const initial: CalendarReminderPreferences = {
  version: 3,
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

function Harness({ onSave = vi.fn(), onPush = vi.fn() }) {
  const [preferences, setPreferences] = useState(initial);
  return (
    <CalendarReminderPreferencesSection
      preferences={preferences}
      busy={false}
      onPreferenceChange={(changes) =>
        setPreferences((current) => ({ ...current, ...changes }))
      }
      onSavePreferences={onSave}
      onSetBrowserPush={onPush}
    />
  );
}

describe("CalendarReminderPreferencesSection", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "calendarReminderPreferences").mockResolvedValue({
      preferences: initial,
      next_alert: {
        at: "2026-12-19T08:45:00Z",
        channel: "in_app",
        state: "enabled",
      },
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("edits rule kinds, channels, category overrides and quiet hours", async () => {
    render(<Harness />);
    expect(await screen.findByText(/Next alert:/)).toHaveTextContent(
      "in app · enabled",
    );
    fireEvent.change(screen.getByLabelText("Timed reminder 1 type"), {
      target: { value: "time_to_leave" },
    });
    expect(screen.getByLabelText("Timed reminder 1 type")).toHaveValue(
      "time_to_leave",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Add category override" }),
    );
    fireEvent.change(screen.getByLabelText("Category 1 tag"), {
      target: { value: "Sports" },
    });
    fireEvent.click(
      screen.getByLabelText("Category 1 reminder 1 browser push"),
    );
    fireEvent.change(screen.getByLabelText("Quiet hours timezone"), {
      target: { value: "America/Chicago" },
    });
    expect(
      screen.getByRole("button", { name: "Save reminder settings" }),
    ).toBeEnabled();
  });

  it("disables invalid saves and keeps browser permission independent", async () => {
    const save = vi.fn();
    const push = vi.fn();
    render(<Harness onSave={save} onPush={push} />);
    fireEvent.change(screen.getByLabelText("Quiet hours timezone"), {
      target: { value: "Not/A_Zone" },
    });
    expect(
      screen.getByRole("button", { name: "Save reminder settings" }),
    ).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Fix reminder rules and quiet hours before saving.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Enable Calendar browser alerts" }),
    );
    expect(push).toHaveBeenCalledWith(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("allows at most five rules in a group", async () => {
    render(<Harness />);
    const add = screen.getByRole("button", { name: "Add timed reminder" });
    for (let index = 0; index < 4; index += 1) fireEvent.click(add);
    await waitFor(() => expect(add).toBeDisabled());
    expect(screen.getAllByLabelText(/Timed reminder \d type/)).toHaveLength(5);
  });
});
