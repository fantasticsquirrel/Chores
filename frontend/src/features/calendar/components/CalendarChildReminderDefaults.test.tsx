import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { apiClient } from "../../../api";
import { CalendarChildReminderDefaults } from "./CalendarChildReminderDefaults";

vi.mock("../../../auth/useAuth", () => ({
  useAuth: () => ({
    user: { id: 1, household_id: 7, role: "PARENT" },
    manageableModuleKeys: ["calendar"],
  }),
}));

const member = {
  id: "11111111-1111-1111-1111-111111111111",
  kind: "child" as const,
  display_name: "Mira",
  accent: "#123456",
  active_from: null,
  active_until: null,
  is_self: false,
  can_view: true,
  can_schedule: true,
};

const defaults = {
  member_id: member.id,
  display_name: "Mira",
  version: 3,
  default_timed_rules: [
    {
      id: "timed",
      kind: "offset" as const,
      amount: 15,
      unit: "minutes" as const,
    },
  ],
  default_all_day_rules: [
    { id: "all-day", kind: "local_time" as const, local_time: "18:00" },
  ],
  timed_opted_out: false,
  all_day_opted_out: false,
};

describe("CalendarChildReminderDefaults", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [member],
      timezone: "Europe/Berlin",
      default_member_id: member.id,
    });
    vi.spyOn(apiClient, "calendarChildReminderDefaults").mockResolvedValue({
      defaults,
    });
    vi.spyOn(
      apiClient,
      "calendarChildReminderDefaultsUpdate",
    ).mockResolvedValue({
      result: { ...defaults, version: 4 },
      operation_id: "saved",
      replayed: false,
      affected_dates: [],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("changes only supervised times and does not expose channels", async () => {
    render(<CalendarChildReminderDefaults />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Mira defaults" }),
    );
    fireEvent.change(
      await screen.findByLabelText("Mira timed reminder 1 amount"),
      {
        target: { value: "30" },
      },
    );
    fireEvent.change(
      screen.getByLabelText("Mira all-day reminder 1 local time"),
      {
        target: { value: "17:30" },
      },
    );
    expect(screen.queryByText(/push/i)).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Save Mira default times" }),
    );
    await screen.findByText("Mira's default times were saved.");
    expect(apiClient.calendarChildReminderDefaultsUpdate).toHaveBeenCalledWith(
      member.id,
      expect.objectContaining({
        expected_version: 3,
        changes: {
          default_timed_rules: [
            { id: "timed", kind: "offset", amount: 30, unit: "minutes" },
          ],
          default_all_day_rules: [
            { id: "all-day", kind: "local_time", local_time: "17:30" },
          ],
        },
      }),
    );
  });

  it("clears stale child data when access is lost", async () => {
    render(<CalendarChildReminderDefaults />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Mira defaults" }),
    );
    await screen.findByLabelText("Mira timed reminder 1 amount");
    vi.mocked(apiClient.calendarChildReminderDefaults).mockRejectedValueOnce(
      new Error("access revoked"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit Mira defaults" }));
    await waitFor(() =>
      expect(
        screen.queryByLabelText("Mira timed reminder 1 amount"),
      ).not.toBeInTheDocument(),
    );
  });
});
