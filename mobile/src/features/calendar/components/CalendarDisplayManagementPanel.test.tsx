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

import { apiClient } from "../../../api/client";
import { CalendarDisplayManagementPanel } from "./CalendarDisplayManagementPanel";

const member = {
  id: "child:2",
  kind: "child" as const,
  display_name: "Sam",
  accent: "#789788",
  active_from: null,
  active_until: null,
  is_self: false,
  can_view: true,
  can_schedule: true,
};
const policy = {
  preset: "today" as const,
  orientation: "auto" as const,
  font_scale: "large" as const,
  member_ids: [],
  layers: ["events" as const],
  theme: "auto" as const,
  sleep_schedule: {
    enabled: false,
    start: "22:00",
    end: "06:30",
    timezone: "Europe/Berlin",
  },
  rotate_presets: [],
  chime: false,
};
const details = {
  pairing_id: "pair-1",
  code: "ABCDEFGH",
  device_name: "Kitchen",
  expires_at: "2026-12-18T23:00:00Z",
  expected_challenge: "challenge",
  preview: {
    generated_at: "2026-12-18T20:00:00Z",
    valid_until: "2026-12-18T20:05:00Z",
    credential_expires_at: "2027-01-18T20:00:00Z",
    household_date: "2026-12-18",
    timezone: "Europe/Berlin",
    preset: "today" as const,
    policy,
    policy_version: 1,
    items: [],
  },
};

describe("CalendarDisplayManagementPanel", () => {
  beforeEach(() => {
    jest.spyOn(apiClient, "calendarDisplays").mockResolvedValue({ items: [] });
    jest
      .spyOn(apiClient, "calendarDisplayPairLookup")
      .mockResolvedValue(details);
    jest
      .spyOn(apiClient, "calendarDisplayApprove")
      .mockResolvedValue({
        result: {
          id: "display-1",
          version: 1,
          name: "Kitchen wall",
          status: "active",
          policy,
          policy_version: 1,
          last_contact_at: null,
          credential_expires_at: null,
        },
        operation_id: "op",
        replayed: false,
        affected_dates: [],
      });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("refreshes changed settings and approves only the exact returned policy", async () => {
    render(
      <CalendarDisplayManagementPanel
        members={[member]}
        onClose={jest.fn()}
        onAccessRevoked={jest.fn()}
      />,
    );
    fireEvent.changeText(screen.getByLabelText("Display code"), "ABCD EFGH");
    fireEvent.press(screen.getByRole("button", { name: "Look up display" }));
    expect(await screen.findByLabelText("Approved device name")).toBeTruthy();
    const monthButtons = screen.getAllByRole("button", { name: "month" });
    fireEvent.press(monthButtons[0]!);
    expect(screen.getByText(/Settings changed/)).toBeTruthy();
    fireEvent.press(
      screen.getByRole("button", { name: "Refresh exact preview" }),
    );
    await waitFor(() =>
      expect(apiClient.calendarDisplayPairLookup).toHaveBeenLastCalledWith({
        user_code: "ABCDEFGH",
        policy: expect.objectContaining({ preset: "month" }),
      }),
    );
    fireEvent.changeText(
      screen.getByLabelText("Approved device name"),
      "Kitchen wall",
    );
    fireEvent(
      screen.getByLabelText("Confirm exact display preview"),
      "valueChange",
      true,
    );
    fireEvent.press(
      screen.getByRole("button", { name: "Approve this exact display" }),
    );
    await waitFor(() =>
      expect(apiClient.calendarDisplayApprove).toHaveBeenCalledWith(
        "pair-1",
        expect.objectContaining({
          device_name: "Kitchen wall",
          expected_challenge: "challenge",
          policy: details.preview.policy,
        }),
      ),
    );
  });
});
